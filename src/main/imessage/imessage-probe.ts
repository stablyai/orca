import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { identity, loadRows } from './chat-db-reader'
import type { Evidence, Probe } from './imessage-transport'
import { requireIMessageHost } from './imessage-switch'
import { verifyChat } from './verified-chat'

export function probeMessages(path: string, { target, claim }: Probe, now = Date.now()): Evidence {
  requireIMessageHost()
  const file = identity(path)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    const high = db.prepare('SELECT coalesce(max(ROWID),0) AS high FROM message').get()?.high
    if (
      typeof high !== 'number' ||
      identity(path) !== file ||
      (claim && (file !== claim.file || high < claim.baseline || high - claim.baseline > 500))
    ) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    if (!target) {
      return { file, high }
    }
    const chats = db
      .prepare(`SELECT guid FROM chat WHERE service_name='iMessage' AND style=45
      AND chat_identifier=? COLLATE NOCASE LIMIT 2`)
      .all(target.address)
    const chatGuid = chats[0]?.guid
    if (!chats.length) {
      return { file, high }
    }
    if (chats.length !== 1 || typeof chatGuid !== 'string') {
      throw new Error('IMESSAGE_CHAT_CHANGED')
    }
    const chat = verifyChat(db, { ...target, chatGuid })
    if (!claim) {
      return { file, high, chatGuid }
    }
    const { rows } = loadRows(
      { db, chat, file, high },
      target,
      claim.baseline,
      high,
      claim.issued,
      now,
      randomBytes(32)
    )
    const matches = rows.findIndex(
      (row) => !row.fromMe && row.sender === target.address && row.text === claim.code
    )
    return { file, high, chatGuid, attempts: rows.length, matched: matches !== -1 && matches < 5 }
  } finally {
    db.close()
  }
}
