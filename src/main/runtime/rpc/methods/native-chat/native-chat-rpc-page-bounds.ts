import {
  nativeChatMessagesShareTranscriptRow,
  type NativeChatMessage
} from '../../../../../shared/native-chat/native-chat-types'
import { agentSessionHostStatusBody } from '../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { boundJournalKeyComponent } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { nativeChatBoundedSemanticRowId } from '../../../../../shared/native-chat/transcript/messages/native-chat-oversized-placeholder'
import type { NativeChatTranscriptAgent } from '../../../../../shared/native-chat/native-chat-agent-support'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'

function oversizedRow(message: NativeChatMessage, inPlace = false): NativeChatMessage {
  const { text, presentation } = agentSessionHostStatusBody('history-item-too-large')
  return {
    id: inPlace ? boundJournalKeyComponent(message.id) : nativeChatBoundedSemanticRowId(message),
    role: inPlace ? message.role : 'system',
    blocks: [{ type: 'text', text, presentation }],
    timestamp: message.timestamp,
    source: message.source,
    ...(message.transcriptOrder !== undefined ? { transcriptOrder: message.transcriptOrder } : {}),
    ...(message.transcriptOffset !== undefined
      ? { transcriptOffset: message.transcriptOffset }
      : {})
  }
}

function groupBytes(group: readonly NativeChatMessage[]): number {
  return group.reduce((bytes, message) => bytes + Buffer.byteLength(JSON.stringify(message)) + 1, 0)
}

function rowGroups(messages: readonly NativeChatMessage[]): NativeChatMessage[][] {
  const groups: NativeChatMessage[][] = []
  for (const message of messages) {
    const last = groups.at(-1)
    if (last && nativeChatMessagesShareTranscriptRow(last.at(-1)!, message)) {
      last.push(message)
    } else {
      groups.push([message])
    }
  }
  return groups
}

/** Outside mobile stream frames only OpenCode's database pages are bounded; JSONL tails are windowed by row count. */
export function openCodeHistoryBudget(agent: NativeChatTranscriptAgent | null): number | undefined {
  return agent === 'opencode' ? HISTORY_PAGE_CONTENT_BUDGET_BYTES : undefined
}

export function boundNativeChatRpcPageByBytes(
  messages: readonly NativeChatMessage[],
  hasMore: boolean,
  beforeOffset: number,
  budgetBytes: number
): { messages: NativeChatMessage[]; hasMore: boolean; beforeOffset: number } {
  const groups = rowGroups(messages)
  const kept: NativeChatMessage[][] = []
  let bytes = 2
  let retained = 0
  for (const group of groups.toReversed()) {
    const size = groupBytes(group)
    if (bytes + size > budgetBytes) {
      if (kept.length === 0) {
        kept.push([oversizedRow(group[0])])
        retained += group.length
      }
      break
    }
    kept.push(group)
    retained += group.length
    bytes += size
  }
  const selected = kept.toReversed().flat()
  const dropped = retained < messages.length
  // Database readers set transcriptOffset; JSONL readers set transcriptOrder only as the record's byte start.
  const cursor = selected[0]?.transcriptOffset ?? selected[0]?.transcriptOrder
  // A legacy projection has no row cursor: explicitly omit the page rather than skip unseen history.
  if (dropped && cursor === undefined) {
    return { messages: messages.length ? [oversizedRow(messages[0])] : [], hasMore, beforeOffset }
  }
  return {
    messages: selected,
    hasMore: hasMore || dropped,
    beforeOffset: dropped ? (cursor ?? beforeOffset) : beforeOffset
  }
}

export function nativeChatRpcAppendBatches(
  messages: readonly NativeChatMessage[],
  budgetBytes: number,
  inPlaceOversizedRows = false
): NativeChatMessage[][] {
  const batches: NativeChatMessage[][] = []
  let batch: NativeChatMessage[] = []
  let bytes = 2
  for (const group of rowGroups(messages)) {
    const whole = groupBytes(group)
    // An update cannot drop omitted siblings, so an in-place bound keeps one row per projected id.
    const bounded =
      2 + whole > budgetBytes
        ? inPlaceOversizedRows
          ? group.map((message) => oversizedRow(message, true))
          : [oversizedRow(group[0])]
        : group
    const size = bounded === group ? whole : groupBytes(bounded)
    if (batch.length > 0 && bytes + size > budgetBytes) {
      batches.push(batch)
      batch = []
      bytes = 2
    }
    batch.push(...bounded)
    bytes += size
  }
  if (batch.length > 0) {
    batches.push(batch)
  }
  return batches
}

/** Streamed rows as frame batches under the budget, or one frame when the stream is unbounded. */
export function nativeChatRpcStreamBatches(
  messages: NativeChatMessage[],
  budgetBytes: number | undefined,
  inPlaceOversizedRows = false
): NativeChatMessage[][] {
  return messages.length > 0 && budgetBytes !== undefined
    ? nativeChatRpcAppendBatches(messages, budgetBytes, inPlaceOversizedRows)
    : [messages]
}
