import type { LarkAppCredential } from './lark-credential-store'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { parseLarkConversationExternalId } from './lark-message-text'
import { larkOwnerDmBindingMatches, readLarkOwnerDmContainer } from './lark-owner-dm-key'

export async function discardLarkOwnerRecoveryReplies(
  journal: ConnectorReplyJournal | null,
  current: LarkAppCredential
): Promise<void> {
  const appId = current.appId
  if (!journal || journal.readOnly) {
    throw new Error('owner_dm_recovery_queue_unavailable')
  }
  const rows = (await journal.read()).filter((row) => {
    const parsed = parseLarkConversationExternalId(row.conversation.externalId)
    const owner = parsed && readLarkOwnerDmContainer(parsed.containerId)
    return (
      (row.account === `lark:${appId}` || row.account === `lark-owner-dm:${appId}`) &&
      parsed &&
      parsed.appId === appId &&
      owner &&
      (!larkOwnerDmBindingMatches(owner, current) ||
        (row.bindingId !== undefined && row.bindingId !== current.installationId))
    )
  })
  const open = rows.filter((row) => !row.fill)
  if (open.length) {
    await journal.fillOutcomes(
      open.map((row) => ({
        account: row.account,
        deliveryId: row.deliveryId,
        answerDeliveryId: row.deliveryId,
        outcome: 'withdrawn' as const,
        ...(row.claimMessageId
          ? { expect: { claimMessageId: row.claimMessageId } }
          : row.cut
            ? { expect: { cutTurnId: row.cut.turnId } }
            : {})
      }))
    )
  }
  await journal.sent(rows.map(({ account, deliveryId }) => ({ account, deliveryId })))
  const keys = new Set(rows.map((row) => JSON.stringify([row.account, row.deliveryId])))
  if (
    (await journal.read()).some((row) => keys.has(JSON.stringify([row.account, row.deliveryId])))
  ) {
    throw new Error('owner_dm_recovery_cleanup_incomplete')
  }
}
