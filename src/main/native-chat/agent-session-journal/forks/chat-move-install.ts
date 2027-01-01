import { lstatSync } from 'node:fs'
import type Database from '../../../sqlite/sync-database'
import type { IncomingAssets } from './chat-move-assets'

/** The clean-up takes its mark in this same writer, and never of a claimed upload. A file it took since
 *  arriving refuses the move. */
export function confirmMoveFiles(
  db: Database.Database,
  { assets }: { assets: Pick<IncomingAssets, 'files'> },
  sessionId: string
) {
  const swept = db.prepare('SELECT 1 FROM agent_session_attachment_sweeps WHERE upload_id=?')
  // Also a file whose path had to be dropped from its row.
  const claim = db.prepare(`INSERT OR IGNORE INTO agent_session_attachment_claims
    (upload_id,session_id,claimed_at) VALUES(?,?,?)`)
  for (const { path, uploadId, size } of assets.files) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size !== size || (uploadId && swept.get(uploadId))) {
      throw new Error('chat_move_invalid_file')
    }
    if (uploadId) {
      claim.run(uploadId, sessionId, Date.now())
    }
  }
}
