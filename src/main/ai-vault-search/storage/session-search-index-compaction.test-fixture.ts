import type SyncDatabase from '../../sqlite/sync-database'
import { insertSearchMessages } from './session-search-message-rows'

export function insertRow(db: SyncDatabase, session: number, row: number, round: number): void {
  const words = Array.from({ length: 12 }, (_, at) => `term${(row * 13 + at * 7 + round) % 5000}`)
  insertSearchMessages(db, session, [{ role: 'user', text: words.join(' '), timestamp: null }])
}
