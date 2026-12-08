import { KnowledgeUploadStore } from './knowledge-upload-store'
import type SyncDatabase from '../../../main/sqlite/sync-database'
import {
  knowledgePublicationReceiptSchema,
  knowledgePublicationSchema
} from '../../../shared/knowledge/knowledge-publication'
import { checkpointKnowledgeGit } from './knowledge-git-history'

export class KnowledgeGitOutbox {
  constructor(
    private readonly root: string,
    private readonly db: SyncDatabase
  ) {}

  async drain(assertCurrent: () => void): Promise<void> {
    while (true) {
      assertCurrent()
      const row = this.db
        .prepare(
          "SELECT o.sequence,o.plan,p.receipt FROM git_outbox o JOIN publications p ON p.sequence=o.sequence WHERE o.state='pending' ORDER BY o.sequence LIMIT 1"
        )
        .get()
      if (!row) {
        return
      }
      const plan = knowledgePublicationSchema.parse(JSON.parse(String(row.plan)))
      const receipt = knowledgePublicationReceiptSchema.parse(JSON.parse(String(row.receipt)))
      let committed = false
      try {
        const commit = await checkpointKnowledgeGit(this.root, plan, receipt.at, undefined, (ref) =>
          new KnowledgeUploadStore(this.db).bytes(ref, assertCurrent)
        )
        assertCurrent()
        receipt.git = { state: 'committed', commit }
        committed = true
      } catch (error) {
        assertCurrent()
        const absent = error instanceof Error && 'code' in error && error.code === 'ENOENT'
        receipt.git = {
          state: absent ? 'unavailable' : 'pending',
          message: absent
            ? 'Git is not installed; the knowledge publication is saved without a Git checkpoint.'
            : 'Knowledge is saved; local Git history is waiting for repository permissions, locks, or unfinished work.'
        }
      }
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db
          .prepare('UPDATE publications SET receipt=? WHERE sequence=?')
          .run(JSON.stringify(receipt), row.sequence)
        if (committed) {
          this.db
            .prepare("UPDATE git_outbox SET state='committed' WHERE sequence=?")
            .run(row.sequence)
        }
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      assertCurrent()
      if (!committed) {
        return
      }
    }
  }
}
