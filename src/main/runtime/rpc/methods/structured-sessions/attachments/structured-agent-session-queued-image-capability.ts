import type { AgentSessionHistoryResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionQueuedMessage } from '../../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  queueBatchSourceList,
  type QueuePublication
} from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import { AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RpcContext } from '../../../core'
import {
  queuedCardHoldsImage,
  queuedImageSourceIds,
  queuedImageReaderSnapshot,
  queuedImageReaderEvent
} from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-queued-image-reader'
import { CLIENT_HISTORY_READER } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import { BOUNDED_FRAME_READER } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frames'
import type { HistoryReader } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { utf8Head } from '../../../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
// Older readers retain the ordinary image source and their supported controls.

type QueuedImageReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>
export function readsQueuedImageCards(ctx: QueuedImageReader): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY) === true
  )
}

export function queuedImageHistoryReader(
  ctx: QueuedImageReader,
  ownAgentOnly = false
): HistoryReader | undefined {
  const base: HistoryReader | undefined =
    ctx.clientKind === 'mobile'
      ? ownAgentOnly
        ? { ...BOUNDED_FRAME_READER, scope: 'own-agent' }
        : BOUNDED_FRAME_READER
      : undefined
  if (readsQueuedImageCards(ctx)) {
    return base
  }
  return {
    ...(base ?? CLIENT_HISTORY_READER),
    snapshot: queuedImageReaderSnapshot,
    queueSourceIds: queuedImageSourceIds
  }
}
export function queuedImageSubscriber(ctx: QueuedImageReader) {
  return readsQueuedImageCards(ctx)
    ? {}
    : {
        readHistorySnapshot: queuedImageReaderSnapshot,
        readQueueSourceIds: queuedImageSourceIds,
        projectJournalEvent: ((journal, event, previous, current, work) =>
          queuedImageReaderEvent(
            journal,
            event,
            imageSourceQueue(previous),
            imageSourceQueue(current),
            work
          )) satisfies typeof queuedImageReaderEvent
      }
}

function imageSourceQueue(publication: QueuePublication | undefined) {
  const source = publication && queueBatchSourceList(publication.queuedMessages)
  return publication && source && source !== publication.queuedMessages
    ? { ...publication, queuedMessages: source }
    : publication
}

function oldImageControl(card: AgentSessionQueuedMessage): AgentSessionQueuedMessage {
  if (!queuedCardHoldsImage(card)) {
    return card
  }
  return {
    ...card,
    body: {
      ...card.body,
      command: { name: 'compact' },
      blocks: [
        {
          type: 'text',
          text: utf8Head(
            card.body.blocks
              .flatMap((block) =>
                block.type === 'text'
                  ? [block.text]
                  : block.type === 'image-ref'
                    ? [block.alt ?? block.path ?? block.url ?? 'Image']
                    : []
              )
              .join('\n'),
            2048
          )
        }
      ]
    }
  }
}
export function projectQueuedImageCardHistory(
  result: AgentSessionHistoryResult,
  ctx: QueuedImageReader
): AgentSessionHistoryResult {
  return readsQueuedImageCards(ctx) || !result.page.queuedMessages
    ? result
    : {
        ...result,
        page: { ...result.page, queuedMessages: result.page.queuedMessages.map(oldImageControl) }
      }
}
export function projectQueuedImageCardPublication(
  publication: QueuePublication,
  ctx: QueuedImageReader
): QueuePublication {
  if (readsQueuedImageCards(ctx)) {
    return publication
  }
  const cards = publication.queuedMessages
  const source = queueBatchSourceList(cards)
  const projected = legacyQueues.get(source) ?? source.map(oldImageControl)
  legacyQueues.set(source, projected)
  return {
    ...publication,
    queuedMessages:
      source === cards
        ? projected
        : [{ ...projected[0]!, batchBlock: cards[0]!.batchBlock }, ...projected.slice(1)]
  }
}

const legacyQueues = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()
