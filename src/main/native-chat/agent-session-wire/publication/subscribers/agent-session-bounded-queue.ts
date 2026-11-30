// Never shorten editable cards: send the longest whole prefix that fits so saving cannot lose hidden text.

import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../history/agent-session-history-page-bounds'
import { jsonBytes } from '../history/json-string-shortening'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'

function stripOptionalItemOwner(
  cards: readonly AgentSessionQueuedMessage[]
): AgentSessionQueuedMessage[] | null {
  let changed = false
  const stripped = cards.map((card) => {
    const from = card.body.from
    const hasNoticeOwner =
      from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined
    const hasBodyOwner = card.body.itemOwner !== undefined
    if (!hasNoticeOwner && !hasBodyOwner) {
      return card
    }
    changed = true
    const { itemOwner: _bodyOwner, ...bodyRest } = card.body
    if (!hasNoticeOwner || !from || from.orchestration?.message !== 'mail-notice') {
      return { ...card, body: bodyRest }
    }
    const { itemOwner: _noticeOwner, ...orchRest } = from.orchestration
    return { ...card, body: { ...bodyRest, from: { ...from, orchestration: orchRest } } }
  })
  return changed ? stripped : null
}

export function boundedQueuePublication(publication: QueuePublication): QueuePublication {
  const cards = publication.queuedMessages
  if (jsonBytes(cards) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
    return publication
  }
  // Drop optional display-only itemOwner metadata before ever dropping a trailing editable card.
  const candidate = stripOptionalItemOwner(cards) ?? cards
  if (candidate !== cards && jsonBytes(candidate) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
    return { ...publication, queuedMessages: candidate }
  }
  let fits = 0
  let fitsNot = candidate.length
  while (fitsNot - fits > 1) {
    const middle = Math.floor((fits + fitsNot) / 2)
    if (jsonBytes(candidate.slice(0, middle)) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      fits = middle
    } else {
      fitsNot = middle
    }
  }
  return { ...publication, queuedMessages: candidate.slice(0, fits) }
}
