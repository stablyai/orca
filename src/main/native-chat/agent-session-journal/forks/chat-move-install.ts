import { lstatSync } from 'node:fs'
import type Database from '../../../sqlite/sync-database'
import type { MovedChatSource } from './chat-move-rows'

/** The clean-up takes its mark in this same writer. A file it took since arriving refuses the move. */
export function confirmMoveFiles(
  db: Database.Database,
  { assets }: MovedChatSource,
  sessionId: string
) {
  const kept = db.prepare(`SELECT 1 FROM agent_session_attachment_claims
    WHERE upload_id=? AND session_id=? AND NOT EXISTS
      (SELECT 1 FROM agent_session_attachment_sweeps WHERE upload_id=?)`)
  for (const { path, uploadId, size } of assets.files) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      stat.size !== size ||
      (uploadId && !kept.get(uploadId, sessionId, uploadId))
    ) {
      throw new Error('chat_move_invalid_file')
    }
  }
}
