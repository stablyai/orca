import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { parseLarkConversationExternalId } from './lark-message-text'
import { readLarkOwnerDmContainer } from './lark-owner-dm-key'

export async function discardLarkOwnerRecoveryReplies(
  journal: ConnectorReplyJournal | null,
  appId: string,
  ownerOpenId: string
): Promise<void> {
  if (!journal || journal.readOnly) {
    throw new Error('owner_dm_recovery_queue_unavailable')
  }
  const rows = (await journal.read()).filter((row) => {
    if (row.account === `lark-owner-dm:${appId}`) {
      return true
    }
    const parsed = parseLarkConversationExternalId(row.conversation.externalId)
    const owner = parsed && readLarkOwnerDmContainer(parsed.containerId)
    return (
      row.account === `lark:${appId}` &&
      parsed &&
      parsed.appId === appId &&
      owner &&
      owner.ownerOpenId === ownerOpenId
    )
  })
  await journal.sent(rows.map(({ account, deliveryId }) => ({ account, deliveryId })))
}
