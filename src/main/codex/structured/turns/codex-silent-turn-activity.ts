import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { isCodexImageGenerationRunningStatus } from '../items/codex-image-item-translation'
import { readCodexThreadItem, type CodexThreadItem } from '../items/codex-thread-item-identity'

export const CODEX_SILENT_TURN_TOOL_ITEM_TYPES: ReadonlySet<string> = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'imageView',
  'imageGeneration',
  'collabAgentToolCall',
  'subAgentActivity',
  'sleep',
  'contextCompaction'
])

const CODEX_GENUINE_TURN_ACTIVITY_METHODS: ReadonlySet<string> = new Set([
  'item/agentMessage/delta',
  'item/plan/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
  'item/commandExecution/outputDelta',
  'item/commandExecution/terminalInteraction',
  'item/fileChange/outputDelta',
  'item/fileChange/patchUpdated',
  'item/mcpToolCall/progress',
  'command/exec/outputDelta',
  'process/outputDelta',
  'process/exited',
  'turn/diff/updated',
  'turn/plan/updated',
  'turn/moderationMetadata',
  'rawResponseItem/completed',
  'rawResponse/completed',
  'item/autoApprovalReview/started',
  'item/autoApprovalReview/completed',
  'autoApprovalReview/strictReviewRequired',
  'thread/compacted',
  'thread/realtime/started',
  'thread/realtime/itemAdded',
  'thread/realtime/item/started',
  'thread/realtime/item/transcript/delta',
  'thread/realtime/item/completed',
  'thread/realtime/transcript/delta',
  'thread/realtime/transcript/done',
  'thread/realtime/outputAudio/delta'
])

export type CodexSilentTurnNotificationEffect =
  | { kind: 'tool-started'; key: string }
  | { kind: 'tool-completed'; key: string; genuine: boolean }
  | { kind: 'token-usage'; signature: string }
  | { kind: 'genuine-activity' }
  | { kind: 'ignore' }

function readFiniteTokenCount(record: Record<string, unknown>, key: string): number | null {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function readCodexTokenUsageSignature(params: unknown): string | null {
  const root = readRecord(params)
  const usage = readRecord(root.tokenUsage)
  const total = readRecord(usage.total)
  const last = readRecord(usage.last)
  const counts = [
    readFiniteTokenCount(total, 'totalTokens') ??
      readFiniteTokenCount(usage, 'totalTokens') ??
      readFiniteTokenCount(root, 'totalTokens'),
    readFiniteTokenCount(total, 'inputTokens') ?? readFiniteTokenCount(usage, 'inputTokens'),
    readFiniteTokenCount(total, 'outputTokens') ?? readFiniteTokenCount(usage, 'outputTokens'),
    readFiniteTokenCount(total, 'reasoningOutputTokens') ??
      readFiniteTokenCount(usage, 'reasoningOutputTokens'),
    readFiniteTokenCount(last, 'totalTokens'),
    readFiniteTokenCount(last, 'inputTokens'),
    readFiniteTokenCount(last, 'outputTokens'),
    readFiniteTokenCount(last, 'reasoningOutputTokens')
  ]
  if (!counts.some((count) => count !== null && count > 0)) {
    return null
  }
  return counts.map((count) => (count === null ? '' : String(count))).join(':')
}

function readHookKey(params: unknown): string {
  const record = readRecord(params)
  const id =
    readString(readRecord(record.run), 'id') ??
    readString(record, 'hookId') ??
    readString(record, 'id') ??
    readString(readRecord(record.hook), 'id') ??
    'active'
  return `hook:${id}`
}

export function classifyCodexSilentTurnNotification(
  method: string,
  params: unknown
): CodexSilentTurnNotificationEffect {
  if (method === 'item/started' || method === 'item/completed') {
    const item = readCodexThreadItem(readRecord(params).item)
    if (!item) {
      return { kind: 'ignore' }
    }
    const key = `item:${item.id}`
    if (method === 'item/started') {
      if (CODEX_SILENT_TURN_TOOL_ITEM_TYPES.has(item.type)) {
        return { kind: 'tool-started', key }
      }
      return item.type === 'userMessage' ? { kind: 'ignore' } : { kind: 'genuine-activity' }
    }
    return { kind: 'tool-completed', key, genuine: item.type !== 'userMessage' }
  }
  if (method === 'hook/started') {
    return { kind: 'tool-started', key: readHookKey(params) }
  }
  if (method === 'hook/completed') {
    return { kind: 'tool-completed', key: readHookKey(params), genuine: true }
  }
  if (method === 'thread/tokenUsage/updated') {
    const signature = readCodexTokenUsageSignature(params)
    return signature ? { kind: 'token-usage', signature } : { kind: 'ignore' }
  }
  if (!CODEX_GENUINE_TURN_ACTIVITY_METHODS.has(method)) {
    return { kind: 'ignore' }
  }
  const record = readRecord(params)
  if (
    (typeof record.delta === 'string' && record.delta.length === 0) ||
    (typeof record.text === 'string' && record.text.length === 0) ||
    (typeof record.output === 'string' && record.output.length === 0)
  ) {
    return { kind: 'ignore' }
  }
  return { kind: 'genuine-activity' }
}

export function applyCodexSilentTurnEffect(
  activeTools: Set<string>,
  effect: CodexSilentTurnNotificationEffect,
  tokenUsage?: { lastSignature: string | null }
): boolean {
  if (effect.kind === 'tool-started') {
    activeTools.add(effect.key)
    return true
  }
  if (effect.kind === 'tool-completed') {
    return activeTools.delete(effect.key) || effect.genuine
  }
  if (effect.kind === 'token-usage') {
    if (!tokenUsage || tokenUsage.lastSignature === effect.signature) {
      return false
    }
    tokenUsage.lastSignature = effect.signature
    return true
  }
  return effect.kind === 'genuine-activity'
}

function hasCodexItemStartedTimestamp(item: CodexThreadItem): boolean {
  return hasCodexItemTimestamp(item, ['startedAtMs', 'startedAt'])
}

function hasCodexItemCompletedTimestamp(item: CodexThreadItem): boolean {
  return hasCodexItemTimestamp(item, ['completedAtMs', 'completedAt'])
}

function hasCodexItemTimestamp(item: CodexThreadItem, keys: readonly string[]): boolean {
  for (const key of keys) {
    const value = item[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return true
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      return true
    }
  }
  return false
}

/** Whether a tool item in a kept in-progress turn snapshot is still running and holds silence. */
export function isCodexSilentTurnSnapshotToolRunning(item: CodexThreadItem): boolean {
  if (!CODEX_SILENT_TURN_TOOL_ITEM_TYPES.has(item.type)) {
    return false
  }
  if (item.type === 'sleep' || item.type === 'contextCompaction') {
    // These items carry no status: a start time without a completion time means still running.
    return (
      !hasCodexItemCompletedTimestamp(item) &&
      (item.status === 'inProgress' || hasCodexItemStartedTimestamp(item))
    )
  }
  if (item.type === 'webSearch') {
    return (
      item.action == null &&
      !hasCodexItemCompletedTimestamp(item) &&
      (typeof item.status !== 'string' || item.status === 'inProgress')
    )
  }
  if (item.type === 'imageGeneration') {
    const status = readString(item, 'status')
    return status === 'inProgress' || isCodexImageGenerationRunningStatus(status)
  }
  return item.status === 'inProgress'
}
