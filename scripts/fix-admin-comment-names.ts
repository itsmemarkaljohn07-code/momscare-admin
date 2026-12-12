// scripts/fix-admin-comment-names.ts
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, DocumentReference } from 'firebase-admin/firestore';

// One-off cleanup: older admin comments stored the admin's email as
// authorName. Replaces it with the clinic name on comments where
// authorRole === 'admin' and authorName contains '@'. Only authorName
// is written.
//
// Walks users -> snapshots -> comments directly (no collection-group
// query, so no extra index is needed).
//
// Dry run by default — prints what would change and writes nothing:
//   npx tsx scripts/fix-admin-comment-names.ts
// Apply the changes:
//   npx tsx scripts/fix-admin-comment-names.ts --apply

const NEW_AUTHOR_NAME = 'MomCare Clinic';
const SAMPLE_SIZE = 10;
const BATCH_LIMIT = 500;

async function main() {
  const apply = process.argv.includes('--apply');

  if (getApps().length === 0) {
    initializeApp({
      credential: cert({
        projectId: process.env.FIREBASE_ADMIN_PROJECT_ID,
        clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      }),
    });
  }
  const db = getFirestore();

  console.log(apply ? 'Mode: APPLY (will write changes)' : 'Mode: DRY RUN (no writes)');

  const matches: { ref: DocumentReference; oldName: string }[] = [];
  let scanned = 0;

  // listDocuments() also returns user/snapshot docs that only exist as
  // parents of subcollections, so no comments are missed.
  const userRefs = await db.collection('users').listDocuments();
  for (const userRef of userRefs) {
    const snapshotRefs = await userRef.collection('snapshots').listDocuments();
    for (const snapshotRef of snapshotRefs) {
      const comments = await snapshotRef.collection('comments').get();
      for (const comment of comments.docs) {
        scanned++;
        const data = comment.data();
        if (
          data.authorRole === 'admin' &&
          typeof data.authorName === 'string' &&
          data.authorName.includes('@')
        ) {
          matches.push({ ref: comment.ref, oldName: data.authorName });
        }
      }
    }
  }

  console.log(`Scanned ${scanned} comments across ${userRefs.length} users.`);
  console.log(`${apply ? 'Updating' : 'Would update'} ${matches.length} admin comments.`);

  if (matches.length > 0) {
    console.log(`Sample (up to ${SAMPLE_SIZE}):`);
    for (const { ref, oldName } of matches.slice(0, SAMPLE_SIZE)) {
      console.log(`  ${ref.path}  "${oldName}" -> "${NEW_AUTHOR_NAME}"`);
    }
  }

  if (!apply) {
    console.log('Dry run only. Re-run with --apply to write these changes.');
    return;
  }

  let written = 0;
  for (let i = 0; i < matches.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const { ref } of matches.slice(i, i + BATCH_LIMIT)) {
      batch.update(ref, { authorName: NEW_AUTHOR_NAME });
    }
    await batch.commit();
    written += Math.min(BATCH_LIMIT, matches.length - i);
    console.log(`✓ ${written}/${matches.length}`);
  }

  console.log('Done.');
}

main().catch((err) => {
  console.error('Cleanup failed:', err);
  process.exit(1);
});
