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
  const name = local ? ctx.runtime.readMachineName() : ctx.runtime.readPairedDeviceName(resolvedBy)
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

function stripOptionalItemOwner(item: AgentJournalRenderItem): AgentJournalRenderItem {
  if (item.body.kind === 'bot-item-note' && item.body.owner !== undefined) {
    const { owner: _owner, ...rest } = item.body
    return { ...item, body: rest }
  }
  if (item.body.kind === 'message') {
    const from = item.body.from
    const hasNoticeOwner =
      from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined
    if (item.body.itemOwner === undefined && !hasNoticeOwner) {
      return item
    }
    const { itemOwner: _bodyOwner, ...bodyRest } = item.body
    if (!hasNoticeOwner || !from || from.orchestration?.message !== 'mail-notice') {
      return { ...item, body: bodyRest }
    }
    const { itemOwner: _noticeOwner, ...orchRest } = from.orchestration
    return { ...item, body: { ...bodyRest, from: { ...from, orchestration: orchRest } } }
  }
  return item
}

function projectItems(
  content: Pick<AgentSessionHistoryPage, 'items' | 'submissions' | 'removedItemIds'>,
  ctx: ReceiptReader,
  budgetBytes: number
): AgentJournalRenderItem[] {
  const items = content.items.map((item) => projectReceiptDeviceItem(item, ctx))
  if (items.every((item, index) => item === content.items[index])) {
    return content.items
  }
  const measured = items.map(measureHistoryItem)
  const submissionBytes = submissionBytesByItemId(content.submissions)
  const bytes = historyContentBytes(measured, content.removedItemIds, submissionBytes)
  // Display metadata must not consume the envelope reserve or displace existing history.
  if (bytes <= budgetBytes) {
    return items
  }
  // Drop optional bot-item owner metadata before ever suppressing existing question/approval receipt labels,
  // re-measuring only the modified rows.
  let strippedAny = false
  const strippedMeasured = measured.slice()
  const withoutOwners = items.map((item, index) => {
    const stripped = stripOptionalItemOwner(item)
    if (stripped !== item) {
      strippedAny = true
      strippedMeasured[index] = measureHistoryItem(stripped)
    }
    return stripped
  })
  if (strippedAny) {
    const strippedBytes = historyContentBytes(
      strippedMeasured,
      content.removedItemIds,
      submissionBytes
    )
    if (strippedBytes <= budgetBytes) {
      return withoutOwners
    }
  }
  return content.items
}

function projectPage(
  page: AgentSessionHistoryPage,
  ctx: ReceiptReader,
  budgetBytes = HISTORY_PAGE_CONTENT_BUDGET_BYTES
): AgentSessionHistoryPage {
  return { ...page, items: projectItems(page, ctx, budgetBytes) }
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
