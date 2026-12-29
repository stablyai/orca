import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import type { MovedChatSource } from './chat-move-rows'

/** The sweep takes its mark in this same writer. It may have finished since staging. */
export function confirmMoveFiles(
  db: Database.Database,
  source: MovedChatSource,
  sessionId: string
) {
  for (const { entry, path, offset, version } of source.assets.files) {
    if (
      entry.uploadId &&
      (!db
        .prepare('SELECT 1 FROM agent_session_attachment_claims WHERE upload_id=? AND session_id=?')
        .get(entry.uploadId, sessionId) ||
        db
          .prepare('SELECT 1 FROM agent_session_attachment_sweeps WHERE upload_id=?')
          .get(entry.uploadId))
    ) {
      throw new Error('chat_move_invalid_file')
    }
    const dir = dirname(path)
    if (entry.uploadId) {
      if (!lstatSync(dirname(dir)).isDirectory()) {
        throw new Error('chat_move_invalid_file')
      }
      if (!lstatSync(dir, { throwIfNoEntry: false })) {
        mkdirSync(dir, { mode: 0o700 })
      }
    }
    if (!lstatSync(dir).isDirectory()) {
      throw new Error('chat_move_invalid_file')
    }
    const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
    if (stat) {
      if (!stat.isFile() || stat.ctimeNs !== version || stat.size !== BigInt(entry.size)) {
        throw new Error('chat_move_invalid_file')
      }
      continue
    }
    if (!entry.uploadId) {
      throw new Error('chat_move_invalid_file')
    }
    const input = openSync(source.path, 'r')
    const bytes = Buffer.alloc(entry.size)
    try {
      if (
        readSync(input, bytes, 0, bytes.length, offset) !== bytes.length ||
        createHash('sha256').update(bytes).digest('hex') !== entry.sha256
      ) {
        throw new Error('chat_move_invalid_file')
      }
    } finally {
      closeSync(input)
    }
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600, flush: true })
    syncDirectoryDurablySync(dir)
    syncDirectoryDurablySync(dirname(dir))
  }
}
