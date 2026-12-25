import * as roomMail from '../../../../../shared/bots/bot-group-room-mail'
import type { OrchestrationDb } from '../orchestration-db'
export function listBotGroupIdsWithUnreadRoomMail(this: OrchestrationDb): string[] {
  // Seek past each address's history in idx_inbox, including mail for rooms since deleted.
  const next = this.db.prepare('SELECT min(to_handle) AS addr FROM messages WHERE to_handle > ?')
  const unread = this.db.prepare('SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 LIMIT 1')
  const groupIds: string[] = []
  let address = roomMail.botGroupRoomMailAddress('')
  for (;;) {
    address = String(next.get(address)?.addr ?? '')
    const id = roomMail.botGroupOfRoomMailAddress(address)
    if (!id) {
      return groupIds
    }
    if (unread.get(address)) {
      groupIds.push(id)
    }
  }
}
