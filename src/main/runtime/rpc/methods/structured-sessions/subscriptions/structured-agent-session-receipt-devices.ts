import { isNativeChatLocalResolver } from '../../../../../../shared/native-chat/input/questions/native-chat-resolution-receipt'
import type {
  AgentJournalRenderItem,
  AgentJournalResolution
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionAttachResult,
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionMutationResult,
  AgentSessionSubscribeEvent
} from '../../../../../../shared/agent-session/agent-session-wire'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  historyContentBytes,
  measureHistoryItem,
  submissionBytesByItemId
} from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  turnSpendBudget,
  withoutTurnSpend
} from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-turn-spend'
import type { RpcContext } from '../../../core'
import { structuredCallerFor } from '../creation/structured-agent-session-gate'

type ReceiptReader = Pick<RpcContext, 'runtime' | 'caller' | 'clientId' | 'clientKind'>

function resolverDevice(
  resolvedBy: string,
  ctx: ReceiptReader
): AgentJournalResolution['resolvedByDevice'] {
  const caller = structuredCallerFor(ctx).callerKey
  const local = isNativeChatLocalResolver(resolvedBy)
  if (resolvedBy === caller || (local && isNativeChatLocalResolver(caller))) {
    return { kind: 'current' }
  }
  const name = local ? ctx.runtime.readMachineName() : ctx.runtime.pairedDeviceName(resolvedBy)
  return name?.trim() ? { kind: 'named', name } : undefined
}

/** Project every read afresh so historical receipts follow current pairing names. */
export function projectReceiptDeviceItem(
  item: AgentJournalRenderItem,
  ctx: ReceiptReader
): AgentJournalRenderItem {
  const { body } = item
  if ((body.kind !== 'question' && body.kind !== 'approval') || !body.resolution.resolvedBy) {
    return item
  }
  const resolvedByDevice = resolverDevice(body.resolution.resolvedBy, ctx)
  return { ...item, body: { ...body, resolution: { ...body.resolution, resolvedByDevice } } }
}

function projectItems(
  content: Pick<AgentSessionHistoryPage, 'items' | 'submissions' | 'removedItemIds'>,
  ctx: ReceiptReader,
  budgetBytes: number,
  direction?: AgentSessionHistoryPage['direction']
): AgentJournalRenderItem[] {
  const items = content.items.map((item) => projectReceiptDeviceItem(item, ctx))
  if (items.every((item, index) => item === content.items[index])) {
    return content.items
  }
  const submissions = submissionBytesByItemId(content.submissions)
  const bytes = (rows: AgentJournalRenderItem[]) =>
    historyContentBytes(rows.map(measureHistoryItem), content.removedItemIds, submissions)
  const total = bytes(items)
  if (total <= turnSpendBudget(budgetBytes, direction)) {
    return items
  }
  // Give resolution receipts the space they had before optional token labels.
  const receipts = items.map(withoutTurnSpend)
  const hadSpend = receipts.some((item, index) => item !== items[index])
  if (hadSpend && bytes(receipts) <= budgetBytes) {
    return receipts
  }
  return total <= budgetBytes ? items : content.items
}

function projectPage(
  page: AgentSessionHistoryPage,
  ctx: ReceiptReader,
  budgetBytes = HISTORY_PAGE_CONTENT_BUDGET_BYTES
): AgentSessionHistoryPage {
  return { ...page, items: projectItems(page, ctx, budgetBytes, page.direction) }
}

export function projectReceiptDeviceHistory(
  result: AgentSessionHistoryResult,
  ctx: ReceiptReader
): AgentSessionHistoryResult {
  return { ...result, page: projectPage(result.page, ctx) }
}

export function projectReceiptDeviceAttach(
  result: AgentSessionMutationResult<AgentSessionAttachResult>,
  ctx: ReceiptReader
): AgentSessionMutationResult<AgentSessionAttachResult> {
  return result.ok
    ? { ...result, value: { ...result.value, page: projectPage(result.value.page, ctx) } }
    : result
}

export function projectReceiptDeviceEvent(
  event: AgentSessionSubscribeEvent,
  ctx: ReceiptReader
): AgentSessionSubscribeEvent {
  const budgetBytes =
    ctx.clientKind === 'mobile'
      ? BOUNDED_FRAME_CONTENT_BUDGET_BYTES
      : HISTORY_PAGE_CONTENT_BUDGET_BYTES
  if (event.type === 'batch') {
    return {
      ...event,
      batch: {
        ...event.batch,
        items: projectItems(event.batch, ctx, budgetBytes)
      }
    }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    return { ...event, page: projectPage(event.page, ctx, budgetBytes) }
  }
  return event
}
