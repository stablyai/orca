import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../../shared/agent-session/agent-session-wire'
import type { LiveConfirmedEditReceipt } from '../../../../shared/agent-session/journal/live-confirmed-edit-receipt'

type PublishedEdit = AgentJournalRenderItem & { editFollowReceipt?: LiveConfirmedEditReceipt }

const MAX_RECENT_EDITS = 512
let nextReceiptOrder = 0
const receipts = new Map<
  string,
  {
    epoch: string
    itemId: string
    sequence: number
    revision: number
    confirmation: LiveConfirmedEditReceipt
  }
>()

export function reserveEditOrder(): number {
  return ++nextReceiptOrder
}

/** Without a session, fence every completion already received, including uncommitted rows. */
export function editFollowOrder(sessionId?: string): number {
  return sessionId === undefined
    ? nextReceiptOrder
    : (receipts.get(sessionId)?.confirmation.order ?? 0)
}

export function recordLiveConfirmedEdit(
  sessionId: string,
  epoch: string,
  item: AgentJournalRenderItem,
  confirmation: LiveConfirmedEditReceipt
): void {
  if (confirmation.order <= editFollowOrder(sessionId)) {
    return
  }
  receipts.delete(sessionId)
  receipts.set(sessionId, {
    epoch,
    itemId: item.itemId,
    sequence: item.sequence,
    revision: item.revision,
    confirmation
  })
  if (receipts.size > MAX_RECENT_EDITS) {
    const oldest = receipts.keys().next().value
    if (oldest !== undefined) {
      receipts.delete(oldest)
    }
  }
}

export function withLiveConfirmedEdits(
  sessionId: string,
  epoch: string,
  items: AgentJournalRenderItem[]
): PublishedEdit[] {
  const receipt = receipts.get(sessionId)
  if (!receipt || receipt.epoch !== epoch) {
    return items
  }
  const index = items.findIndex(
    (item) =>
      item.itemId === receipt.itemId &&
      item.sequence === receipt.sequence &&
      item.revision === receipt.revision &&
      item.body.kind === 'diff' &&
      !item.recovered &&
      item.agentId === undefined
  )
  const item = items[index]
  if (!item) {
    return items
  }
  const liveItem: PublishedEdit = {
    ...item,
    editFollowReceipt: receipt.confirmation
  }
  return items.with(index, liveItem)
}

export function publishLiveConfirmedEdit(
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (event.type !== 'batch' || event.hasNewer || event.batch.items.length === 0) {
    return event
  }
  const { batch, sessionId } = event
  const items = withLiveConfirmedEdits(sessionId, batch.cursor.epoch, batch.items)
  return items === batch.items ? event : { ...event, batch: { ...batch, items } }
}
