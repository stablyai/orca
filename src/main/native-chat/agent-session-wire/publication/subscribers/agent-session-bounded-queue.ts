// Never shorten editable cards: send the longest whole prefix that fits so saving cannot lose hidden text.

import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../history/agent-session-history-page-bounds'
import { jsonBytes } from '../history/json-string-shortening'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'

export function boundedQueuePublication(publication: QueuePublication): QueuePublication {
  const original = publication.queuedMessages
  if (jsonBytes(original) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
    return publication
  }
  const first = original[0]
  const cards: QueuePublication['queuedMessages'] = first?.batchRevision
    ? [{ ...first, batchBlock: 'incomplete' }, ...original.slice(1)]
    : original
  let fits = 0
  let fitsNot = cards.length
  while (fitsNot - fits > 1) {
    const middle = Math.floor((fits + fitsNot) / 2)
    if (jsonBytes(cards.slice(0, middle)) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      fits = middle
    } else {
      fitsNot = middle
    }
  }
  return { ...publication, queuedMessages: cards.slice(0, fits) }
}
