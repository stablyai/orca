import type { JournalQueueReadCard } from '../../agent-session-journal/journal-domain-queue-reads'
import {
  QUEUED_MESSAGE_PAUSED_SEND_FAILED,
  type AgentSessionQueuedMessage,
  type AgentSessionQueuedMessagePausedReason
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
export function computePublishedQueuedMessages(
  rows: readonly JournalQueueReadCard[],
  publishTargetAgent: boolean,
  hermes: boolean
) {
  let hasGuide = false
  const published: AgentSessionQueuedMessage[] = []
  for (const row of rows) {
    const displayOnly = row.guidancePending || row.guidanceUnconfirmed
    hasGuide ||= !!displayOnly
    if (!displayOnly && row.state !== 'waiting' && row.state !== 'returned') {
      continue
    }
    const held = row.state === 'waiting' && row.holdReason !== null
    const steers =
      row.state === 'waiting' &&
      !held &&
      row.deliveryMode === 'steer' &&
      row.unattended === false &&
      row.body.command === undefined
    let body = row.body
    let itemOwner = row.body.itemOwner
    if (itemOwner !== undefined) {
      const { itemOwner: extracted, ...wireBody } = row.body
      itemOwner = extracted
      body = wireBody
    }
    published.push({
      messageId: row.messageId,
      position: row.position,
      body,
      state: row.state === 'returned' ? 'returned' : 'waiting',
      ...(hermes &&
        row.rowRevision !== undefined && {
          rowRevision: row.rowRevision,
          fingerprint: row.fingerprint
        }),
      ...(displayOnly && {
        paused: true as const,
        guidancePending: row.guidancePending,
        guidanceUnconfirmed: row.guidanceUnconfirmed
      }),
      ...(itemOwner ? { itemOwner } : {}),
      ...(held ? { paused: true as const } : {}),
      // Unknown stored reasons remain plain holds.
      ...(held && isPublishedPausedReason(row.holdReason) ? { pausedReason: row.holdReason } : {}),
      ...(row.state === 'returned' ? { returnedReason: row.returnedReason } : {}),
      ...(row.state === 'returned' && row.returnedRejection
        ? { returnedRejection: row.returnedRejection }
        : {}),
      ...(steers ? { steers: true as const } : {}),
      ...(publishTargetAgent && row.targetSelection
        ? { targetAgent: row.targetSelection.agent }
        : {})
    })
  }
  return { list: published, hasGuide }
}

function isPublishedPausedReason(
  reason: string | null
): reason is AgentSessionQueuedMessagePausedReason {
  return reason === QUEUED_MESSAGE_PAUSED_SEND_FAILED
}
