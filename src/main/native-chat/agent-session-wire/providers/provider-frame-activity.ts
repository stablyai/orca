import type { AgentSessionTurnRetryActivity } from '../../../../shared/agent-session/agent-session-wire'
import { normalizeOptionalField } from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import {
  NATIVE_CHAT_COMPACTING_ACTIVITY,
  formatNativeChatDuration
} from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage,
  readCodexErrorWillRetry
} from '../../../codex/app-server/codex-structured-thread-facts'
import { CODEX_ITEM_START_ACTIVITY } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { isCodexConnectionFailure, isCodexServerOverloaded } from './codex-retry-details'
import { mapProviderRetryTurnActivity, parseRetryAttemptRatio } from './provider-retry-activity'

export const MAX_PROVIDER_ACTIVITY_LENGTH = 160

type ActivityText = string | null | undefined

export type ProviderFrameActivityUpdate =
  | { text: string; retry?: AgentSessionTurnRetryActivity }
  | null
  | undefined

function textActivity(text: ActivityText): ProviderFrameActivityUpdate {
  if (text === undefined || text === null) {
    return text
  }
  return { text }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringField(source: Record<string, unknown> | null, key: string): string | null {
  const value = source?.[key]
  return typeof value === 'string' && value.trim() ? value : null
}

/** Use reasoning headlines for activity, excluding the summary body. */
function reasoningHeadline(text: string | null | undefined): ActivityText {
  const line = text?.split(/\r?\n/).find((candidate) => candidate.trim())
  if (!line) {
    return null
  }
  // Partial bold headlines flicker; retain previous activity until their closing marker.
  return /^\s*\*\*/.test(line) && !/\*\*.+\*\*/.test(line) ? undefined : line
}

export function providerActivityText(value: unknown): string | null {
  const normalized = normalizeOptionalField(value, MAX_PROVIDER_ACTIVITY_LENGTH + 1)
  if (!normalized) {
    return null
  }
  const unwrapped = normalized
    .replace(/^(?:#{1,6}|[-+])\s+/, '')
    .replace(/^\*\*(.+)\*\*$/, '$1')
    .replace(/^`(.+)`$/, '$1')
    .trim()
  if (
    !unwrapped ||
    /^[{[]/.test(unwrapped) ||
    /^[\w.-]+\s*[\u00B7-]\s*(?:notification:|message:|item\/)/i.test(unwrapped) ||
    (/^[\w:./-]+$/.test(unwrapped) && /[:/]/.test(unwrapped)) ||
    !/\p{L}/u.test(unwrapped)
  ) {
    return null
  }
  const characters = Array.from(unwrapped)
  if (characters.length <= MAX_PROVIDER_ACTIVITY_LENGTH) {
    return unwrapped
  }
  const head = characters.slice(0, MAX_PROVIDER_ACTIVITY_LENGTH - 1).join('')
  const boundary = head.lastIndexOf(' ')
  const clipped = boundary >= MAX_PROVIDER_ACTIVITY_LENGTH * 0.6 ? head.slice(0, boundary) : head
  return `${clipped.trimEnd()}…`
}

export function codexProviderFrameActivity(
  method: string,
  payload: unknown,
  reasoningText?: string | null,
  observedAt?: number
): ProviderFrameActivityUpdate {
  const source = record(payload)
  if (method === 'error') {
    if (!readCodexErrorWillRetry(payload)) {
      return null
    }
    const message = readCodexErrorMessage(payload)
    const additionalDetails = readCodexErrorAdditionalDetails(payload)
    const info = readCodexErrorInfo(payload)
    const hasStatus =
      typeof info?.status === 'number' && Number.isInteger(info.status) && info.status > 0
    const attempts = parseRetryAttemptRatio(message)
    return mapProviderRetryTurnActivity({
      status: info?.status,
      error: info?.error,
      attempt: attempts?.attempt,
      maxAttempts: attempts?.maxAttempts,
      serverOverloaded: additionalDetails !== null && isCodexServerOverloaded(additionalDetails),
      connectionError: additionalDetails !== null && isCodexConnectionFailure(additionalDetails),
      observedAt,
      rawMessage: additionalDetails ?? (hasStatus ? undefined : message)
    })
  }
  if (method === 'item/mcpToolCall/progress') {
    return textActivity(providerActivityText(stringField(source, 'message')))
  }
  if (method === 'item/reasoning/summaryTextDelta') {
    const headline = reasoningHeadline(reasoningText)
    return textActivity(headline === undefined ? undefined : providerActivityText(headline))
  }
  if (method === 'item/reasoning/summaryPartAdded') {
    return null
  }
  const item = record(source?.item)
  const itemType = stringField(item, 'type')
  if (itemType === 'sleep') {
    if (method === 'item/completed') {
      return null
    }
    if (method === 'item/started') {
      const durationMs = item?.durationMs
      return textActivity(
        typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
          ? `Waiting for ${formatNativeChatDuration(Math.ceil(durationMs / 1000))}`
          : 'Waiting'
      )
    }
  }
  if (
    method === 'thread/compacted' ||
    (method === 'item/completed' && itemType === 'contextCompaction')
  ) {
    return null
  }
  if (method !== 'item/started') {
    return undefined
  }
  if (itemType === 'contextCompaction') {
    return textActivity(NATIVE_CHAT_COMPACTING_ACTIVITY)
  }
  return textActivity(itemType ? (CODEX_ITEM_START_ACTIVITY[itemType] ?? null) : null)
}

function isClaudeRetryClearingFrameKind(kind: string): boolean {
  return (
    kind === 'message:stream_event:message_start' ||
    kind === 'message:stream_event:content_block_start' ||
    kind === 'message:stream_event:content_block_delta' ||
    kind === 'message:assistant' ||
    kind === 'message:tool_progress'
  )
}

/** Claude status tokens add no useful narration; task prose belongs to spawned work. Compaction and provider retries explain a wait. */
export function claudeProviderFrameActivity(
  kind: string,
  payload: unknown,
  observedAt?: number
): ProviderFrameActivityUpdate {
  const source = record(payload)
  if (kind === 'message:system:api_retry') {
    return mapProviderRetryTurnActivity({
      status: source?.error_status,
      error: source?.error,
      attempt: source?.attempt,
      maxAttempts: source?.max_retries,
      delayMs: source?.retry_delay_ms,
      connectionError: source?.error_status === null,
      observedAt,
      rawMessage: stringField(source, 'error_message') ?? stringField(source, 'message')
    })
  }
  if (kind === 'message:system:status') {
    return textActivity(
      stringField(source, 'status') === 'compacting' ? NATIVE_CHAT_COMPACTING_ACTIVITY : null
    )
  }
  if (
    kind === 'message:system:task_started' ||
    kind === 'message:system:task_progress' ||
    kind === 'message:system:task_updated' ||
    kind === 'message:system:control_request_progress' ||
    kind === 'message:tool_progress'
  ) {
    return null
  }
  return undefined
}

/** Clear retry activity only on root stream, assistant, or tool activity without disturbing compaction. */
export function createClaudeProviderActivityReader(): (
  kind: string,
  payload: unknown,
  observedAt?: number
) => ProviderFrameActivityUpdate {
  let retrying = false
  return (kind, payload, observedAt) => {
    const update = claudeProviderFrameActivity(kind, payload, observedAt)
    if (retrying) {
      if (update) {
        retrying = Boolean(update.retry)
        return update
      }
      if (isClaudeRetryClearingFrameKind(kind)) {
        retrying = false
        return null
      }
      return undefined
    }
    if (update !== undefined) {
      retrying = Boolean(update?.retry)
      return update
    }
    return undefined
  }
}

/** Publishes what the newest item still open last said: only its own end takes an item's words away. */
export function createCodexProviderActivityReader(): (
  method: string,
  payload: unknown,
  observedAt?: number
) => ProviderFrameActivityUpdate {
  const read = createCodexFrameActivityReader()
  const words = new Map<string, ProviderFrameActivityUpdate>()
  // Items as they last spoke; one that ended is dropped once it comes last.
  const order: string[] = []
  return (method, payload, observedAt) => {
    const update = read(method, payload, observedAt)
    const source = record(payload)
    const item = stringField(record(source?.item), 'id') ?? stringField(source, 'itemId')
    if (update === undefined && !(method === 'item/completed' && item && words.has(item))) {
      return undefined
    }
    if (!item) {
      // A retry or a finished compaction leaves no item's words behind.
      words.clear()
      order.length = 0
      return update
    }
    const shown = order.at(-1)
    if (update) {
      words.set(item, update)
      if (item !== shown) {
        order.push(item)
      }
      return update
    }
    words.delete(item)
    order.length = order.findLastIndex((id) => words.has(id)) + 1
    const last = order.at(-1)
    return last && last === shown ? undefined : (words.get(last ?? '') ?? null)
  }
}

/** Retain the current headline without materializing the full transcript. */
function createCodexFrameActivityReader(): (
  method: string,
  payload: unknown,
  observedAt?: number
) => ProviderFrameActivityUpdate {
  let itemId: unknown
  let summaryIndex: unknown
  let headline = ''
  let complete = false
  let retrying = false
  const limit = MAX_PROVIDER_ACTIVITY_LENGTH * 2 + 16
  const settle = (method: string, update: ProviderFrameActivityUpdate) => {
    if (update !== undefined) {
      retrying = Boolean(update?.retry)
      return update
    }
    if (retrying && method.startsWith('item/')) {
      retrying = false
      return null
    }
    return undefined
  }
  return (method, payload, observedAt) => {
    if (
      method !== 'item/reasoning/summaryTextDelta' &&
      method !== 'item/reasoning/summaryPartAdded'
    ) {
      return settle(method, codexProviderFrameActivity(method, payload, undefined, observedAt))
    }
    const source = record(payload)
    if (!stringField(source, 'itemId')) {
      return settle(method, undefined)
    }
    if (
      source?.itemId !== itemId ||
      source?.summaryIndex !== summaryIndex ||
      method === 'item/reasoning/summaryPartAdded'
    ) {
      itemId = source?.itemId
      summaryIndex = source?.summaryIndex
      headline = ''
      complete = false
    }
    if (method === 'item/reasoning/summaryPartAdded') {
      return settle(method, null)
    }
    if (complete || typeof source?.delta !== 'string') {
      return settle(method, undefined)
    }
    headline += source.delta.slice(0, limit - headline.length)
    const line = headline.trimStart().split(/\r?\n/, 1)[0]
    complete =
      headline.length === limit || /\r?\n/.test(headline.trimStart()) || /^\*\*.+\*\*/.test(line)
    if (complete && line.startsWith('**') && !/\*\*.+\*\*/.test(line)) {
      return settle(method, textActivity(providerActivityText(line.slice(2))))
    }
    return settle(method, codexProviderFrameActivity(method, payload, line, observedAt))
  }
}
