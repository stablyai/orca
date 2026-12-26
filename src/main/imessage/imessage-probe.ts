import { randomBytes } from 'node:crypto'
import { withMessagesSnapshot } from './messages-snapshot'
import { canonicalPeer } from '../../shared/imessage-address'
import { loadRows } from './chat-db-reader'
import type { Evidence, Probe } from './imessage-transport'
import { verifyChat } from './verified-chat'

export function probeMessages(path: string, { target, claim }: Probe, now = Date.now()): Evidence {
  return withMessagesSnapshot(path, ({ db, file, high }) => {
    if (claim && (file !== claim.file || high < claim.baseline || high - claim.baseline > 500)) {
      return { file, high, invalidated: true }
    }
    if (!target) {
      return { file, high }
    }
    db.function('imessage_peer', { deterministic: true, directOnly: true }, canonicalPeer)
    const chats = db
      .prepare(`SELECT guid FROM chat WHERE service_name='iMessage' AND style=45
      AND imessage_peer(chat_identifier)=? LIMIT 2`)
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
    const rows = loadRows(
      { db, chat, file, high },
      target,
      claim.baseline,
      high,
      claim.issued,
      now,
      randomBytes(32)
    ).rows.filter((row) => !row.photo)
    const matches = rows.findIndex(
      (row) => !row.fromMe && row.sender === target.address && row.text === claim.code
    )
    return { file, high, chatGuid, attempts: rows.length, matched: matches !== -1 && matches < 5 }
  })
}
