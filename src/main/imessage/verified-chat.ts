import type { DatabaseSync } from 'node:sqlite'
import type { SelfChat } from './imessage-state'
import { canonicalEmail, canonicalPeer } from '../../shared/imessage-address'

export function verifyChat(db: DatabaseSync, target: SelfChat): number {
  const { address, accountId, chatGuid } = target
  const login = target.dedicatedAccount ?? address
  const chats = db
    .prepare(`SELECT ROWID AS id, chat_identifier, account_login FROM chat
    WHERE guid = ? AND service_name = 'iMessage' AND style = 45 LIMIT 2`)
    .all(chatGuid)
  const chat = chats[0]
  if (
    !accountId ||
    canonicalEmail(login) !== login ||
    target.dedicatedAccount === address ||
    !chatGuid ||
    chats.length !== 1 ||
    typeof chat.id !== 'number' ||
    canonicalPeer(address) !== address ||
    canonicalPeer(chat.chat_identifier) !== address ||
    (chat.account_login && canonicalEmail(chat.account_login) !== login)
  ) {
    throw new Error('IMESSAGE_CHAT_CHANGED')
  }
  const participants = db
    .prepare(`SELECT h.id, h.service FROM chat_handle_join j
    LEFT JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id = ? LIMIT 2`)
    .all(chat.id)
  if (
    participants.length !== 1 ||
    participants[0].service !== 'iMessage' ||
    canonicalPeer(participants[0].id) !== address
  ) {
    throw new Error('IMESSAGE_PARTICIPANTS_CHANGED')
  }
  return chat.id
}
