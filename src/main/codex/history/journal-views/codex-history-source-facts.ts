import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isDeepStrictEqual } from 'node:util'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import {
  codexCommandOutput,
  codexDynamicToolOutput,
  mcpToolOutput,
  readCodexCappedOutputMeta
} from '../../structured/items/codex-item-result-readers'
import { digestPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { readRecord } from '../../app-server/codex-item-field-readers'

const TURN_TERMINAL = new Set(['completed', 'failed', 'interrupted'])
/** Tool items whose saved run state and output follow their provider status. */
export const STATUS_TRACKED_TOOL_TYPES = [
  'commandExecution',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall'
]
/** Tool items a saved tool row or a child item's parent call may come from. */
export const HISTORY_TOOL_CALL_TYPES = [...STATUS_TRACKED_TOOL_TYPES, 'fileChange', 'webSearch']
export const HISTORY_ASSOCIATION = [
  'type',
  'role',
  'agentId',
  'parentAgentId',
  'providerParentRef',
  'producerKind',
  'attempt',
  'producer',
  'senderThreadId',
  'parentCallId',
  'parentToolCallId',
  'callId'
]
export const HISTORY_ITEM_TIMINGS = [
  'startedAtMs',
  'completedAtMs',
  'startedAt',
  'completedAt'
] as const

export function copyKnown(
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => source[key] != null).map((key) => [key, source[key]])
  )
}

export function terminalHistoryStatus(value: unknown): boolean {
  return typeof value === 'string' && TURN_TERMINAL.has(value)
}

export function compatibleHistoryStatus(previous: unknown, next: unknown): boolean {
  return (
    !terminalHistoryStatus(previous) ||
    next == null ||
    next === previous ||
    !['inProgress', ...TURN_TERMINAL].includes(String(next))
  )
}

export function historyInvocationFields(item: CodexThreadItem): Record<string, unknown> {
  const keys =
    item.type === 'commandExecution'
      ? ['command', 'cwd']
      : item.type === 'mcpToolCall'
        ? ['server', 'tool', 'arguments']
        : item.type === 'dynamicToolCall'
          ? ['namespace', 'tool', 'arguments']
          : item.type === 'collabAgentToolCall'
            ? ['tool', 'prompt']
            : item.type === 'imageView'
              ? ['path']
              : item.type === 'userMessage'
                ? ['clientId', 'content']
                : []
  return Object.fromEntries(
    [...HISTORY_ASSOCIATION, ...keys]
      .filter((key) => Object.hasOwn(item, key))
      .map((key) => [key, item[key]])
  )
}

export function compatibleHistoryInvocation(
  previous: CodexThreadItem,
  next: CodexThreadItem
): boolean {
  const a = historyInvocationFields(previous),
    b = historyInvocationFields(next)
  return Object.keys(b).every((key) => !Object.hasOwn(a, key) || isDeepStrictEqual(a[key], b[key]))
}

function itemTerminal(item: CodexThreadItem): boolean {
  switch (item.type) {
    case 'commandExecution':
    case 'fileChange':
      return ['completed', 'failed', 'declined'].includes(String(item.status))
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall':
    case 'imageGeneration':
      return ['completed', 'failed', 'interrupted'].includes(String(item.status))
    default:
      return false
  }
}

export function historyItemFinality(item: CodexThreadItem): boolean {
  return (
    itemTerminal(item) ||
    HISTORY_ITEM_TIMINGS.some(
      (key) =>
        key.startsWith('completed') &&
        typeof item[key] === 'number' &&
        Number.isFinite(item[key]) &&
        item[key] !== 0
    ) ||
    (item.type === 'webSearch' && item.action != null)
  )
}

/** Sparse enrichment conserves known final values; it never merges arbitrary raw bags. */
function fillsKnown(previous: unknown, next: unknown): boolean {
  if (
    next == null ||
    previous == null ||
    previous === '' ||
    (Array.isArray(previous) && !previous.length)
  ) {
    return true
  }
  if (
    typeof previous === 'object' &&
    typeof next === 'object' &&
    !Array.isArray(previous) &&
    !Array.isArray(next)
  ) {
    const a = readRecord(previous),
      b = readRecord(next)
    return Object.keys(b).every((key) => !Object.hasOwn(a, key) || fillsKnown(a[key], b[key]))
  }
  return isDeepStrictEqual(previous, next)
}

export function historyToolOutputText(item: CodexThreadItem) {
  return item.type === 'commandExecution'
    ? codexCommandOutput(item)
    : item.type === 'mcpToolCall'
      ? mcpToolOutput(item)
      : item.type === 'dynamicToolCall'
        ? codexDynamicToolOutput(item)
        : null
}

function outputIdentity(item: CodexThreadItem) {
  const text = historyToolOutputText(item)
  if (text === null) {
    return null
  }
  return { text, cap: readCodexCappedOutputMeta(item, text) }
}

// A preview and the whole result can agree even if their text differs, and vice versa.
function sameFinalOutput(
  old: CodexThreadItem,
  next: CodexThreadItem,
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const left = outputIdentity(old)
  const right = outputIdentity(next)
  if (!left || !right || (!left.cap && !right.cap)) {
    return true
  }
  const aDigest = left.cap?.digest ?? digestPayload(left.text)
  const bDigest = right.cap?.digest ?? digestPayload(right.text)
  if (aDigest !== bDigest || (old.error == null) !== (next.error == null)) {
    return false
  }
  for (const key of ['aggregatedOutput', 'result', 'error', 'contentItems']) {
    if (Object.hasOwn(a, key) && Object.hasOwn(b, key)) {
      delete a[key]
      delete b[key]
    }
  }
  return true
}

function results(item: CodexThreadItem): Record<string, unknown> {
  const anchors = historyInvocationFields(item)
  return Object.fromEntries(
    Object.entries(item).filter(
      ([key]) =>
        !Object.hasOwn(anchors, key) &&
        !['prActionOutput', 'id', 'status', 'threadId', 'turnId', ...HISTORY_ITEM_TIMINGS].includes(
          key
        )
    )
  )
}

export function reconcileHistoryItem(
  previous: { item: CodexThreadItem; final: boolean } | undefined,
  item: CodexThreadItem,
  rawTurnTerminal: boolean
): { item: CodexThreadItem; final: boolean } | null {
  if (previous) {
    const old = previous.item
    if (
      !compatibleHistoryInvocation(old, item) ||
      HISTORY_ITEM_TIMINGS.some(
        (key) =>
          key.startsWith('started') &&
          old[key] != null &&
          item[key] != null &&
          old[key] !== item[key]
      )
    ) {
      return null
    }
    if (
      itemTerminal(old) &&
      item.status != null &&
      item.status !== old.status &&
      ['inProgress', 'completed', 'failed', 'declined', 'interrupted'].includes(String(item.status))
    ) {
      return null
    }
    const oldResults = results(old),
      nextResults = results(item)
    if (item.type === 'collabAgentToolCall') {
      delete oldResults.receiverThreadIds
      delete nextResults.receiverThreadIds
    }
    if (
      previous.final &&
      (!sameFinalOutput(old, item, oldResults, nextResults) || !fillsKnown(oldResults, nextResults))
    ) {
      return null
    }
    const merged: CodexThreadItem = { ...old, ...item, id: old.id }
    if (old.type === 'collabAgentToolCall') {
      merged.receiverThreadIds = [
        ...new Set([
          ...(Array.isArray(old.receiverThreadIds) ? old.receiverThreadIds : []),
          ...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [])
        ])
      ]
      const states = { ...readRecord(old.agentsStates) }
      for (const [id, state] of Object.entries(readRecord(item.agentsStates))) {
        states[id] = { ...readRecord(states[id]), ...readRecord(state) }
      }
      merged.agentsStates = states
    }
    if (item.type === 'mcpToolCall' && (item.error !== undefined || item.result !== undefined)) {
      delete merged.error
      delete merged.result
      if (item.error !== undefined) {
        merged.error = item.error
      }
      if (item.result !== undefined) {
        merged.result = item.result
      }
    }
    if (itemTerminal(old)) {
      merged.status = old.status
    }
    for (const key of HISTORY_ITEM_TIMINGS) {
      if (old[key] != null) {
        merged[key] = old[key]
      }
    }
    item = merged
  }
  return { item, final: previous?.final === true || historyItemFinality(item) || rawTurnTerminal }
}

export type HistoryAnchor = { key: string; saved: AgentJournalRenderItem }
export type CodexHistoryObservation = NonNullable<ReturnType<typeof reconcileHistoryItem>> & {
  identity: AgentJournalItemIdentity
  saved: AgentJournalRenderItem | null
  native?: string
  parent?: string
  anchors: HistoryAnchor[]
  bytes: number
}
export type CodexHistoryObservedTurn = {
  id: string
  source: Record<string, unknown>
  items: Map<string, CodexHistoryObservation>
  saved: AgentJournalRenderItem | null
  key: string
  hidden: boolean
  /** Codex's own latest status for the turn, kept even when its other facts are set aside. */
  reported?: unknown
}

export const CODEX_OUTPUT_PREFIX = Symbol('codexOutputPrefix')
