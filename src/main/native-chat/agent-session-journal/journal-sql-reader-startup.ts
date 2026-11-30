import type { MessagePort } from 'node:worker_threads'
import Database from '../../sqlite/sync-database'
import { readJournalRunChatWriterFloor } from './database/journal-run-chat-writer-floor'

export function openJournalSqlReaderAtStartup(
  port: MessagePort,
  data: { stateDirectory?: unknown; filename?: unknown; originalFilename?: unknown }
): Database.Database | undefined {
  if (typeof data.stateDirectory === 'string') {
    port.postMessage(readJournalRunChatWriterFloor(data.stateDirectory))
    queueMicrotask(() => port.close())
    return undefined
  }
  if (typeof data.filename !== 'string' || typeof data.originalFilename !== 'string') {
    throw new Error('journal SQL reader requires a database path')
  }
  const db = new Database(data.filename, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    db.pragma('cache_size = -2048')
    if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') {
      throw new Error('journal SQL reader requires WAL mode')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
