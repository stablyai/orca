// How a "Left this thread" line is named where it is sent, and whether one still waiting is true.
import { createHash } from 'node:crypto'
import type { JournalConnectorReplyKey } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { readThreadMute } from './external-conversation-link-writes'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { isLocalLeaveLineDeliveryId, localLeaveLineDeliveryId } from './local-connector-replies'

type Thread = Pick<ExternalConversationLink, 'source' | 'externalId'>

/** One post per thread and turn, however often it is retried or resumed, whichever chat it is in. */
export function leaveLineReplyId(link: Thread, turnId: number): string {
  const id = `${link.source}:${link.externalId}:${turnId}`
  return `leave-${createHash('sha256').update(id).digest('base64url')}`
}

/** Whether a local connector's outbox row is a line that is no longer true: an @mention brought the
 *  bot back since it was queued. A thread left again since is told by that leave's own line. */
export function leaveLineRowOutdated(
  store: ExternalConversationLinkStore,
  link: Thread,
  { account, deliveryId }: JournalConnectorReplyKey
): boolean {
  const thread = isLocalLeaveLineDeliveryId(deliveryId) ? readThreadMute(store, link) : null
  if (typeof thread !== 'object' || thread === null) {
    return false
  }
  const { muted, leaveLine } = thread
  return (
    !muted ||
    (leaveLine !== undefined &&
      deliveryId !==
        localLeaveLineDeliveryId(leaveLineReplyId(link, leaveLine), account, link.externalId))
  )
}
