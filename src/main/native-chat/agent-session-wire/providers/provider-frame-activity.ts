import type { AgentSessionTurnRetryActivity } from '#shared/agent-session/agent-session-wire'
import { normalizeOptionalField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import {
  NATIVE_CHAT_COMPACTING_ACTIVITY,
  formatNativeChatDuration
} from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage,
  readCodexErrorWillRetry
} from '../../../codex/app-server/codex-structured-thread-facts'
import { CODEX_TEXT_ITEM_TYPES } from '../../../codex/app-server/codex-relay-item-continuation'
import { CODEX_SUBAGENT_ITEM_TYPE } from '../../../codex/structured/background-work/codex-subagent-activity'
import { codexItemBody } from '../../../codex/structured/items/codex-structured-item-translation'
import { readCodexThreadItem } from '../../../codex/structured/items/codex-thread-item-identity'
import { isCodexConnectionFailure, isCodexServerOverloaded } from './codex-retry-details'
import { mapProviderRetryTurnActivity, parseRetryAttemptRatio } from './provider-retry-activity'
import { asPlainRecord } from '#shared/validation/plain-record'

const MAX_PROVIDER_ACTIVITY_LENGTH = 160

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

function providerActivityText(value: unknown): string | null {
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

/** An older tool can finish, or a sent message arrive, while the provider still retries. */
function isCodexModelWork(method: string, payload: unknown, repeatedStart: boolean): boolean {
  const source = asPlainRecord(payload)
  if (method !== 'item/started' && method !== 'item/completed') {
    return (
      method === 'thread/compacted' ||
      (/^item\/(?:agentMessage|plan|reasoning)\//.test(method) &&
        typeof source?.delta === 'string' &&
        source.delta !== '')
    )
  }
  const item = readCodexThreadItem(source?.item)
  if (!item || item.type === 'contextCompaction') {
    return item !== null
  }
  return method === 'item/started'
    ? !repeatedStart &&
        !['userMessage', 'hookPrompt', 'functionCallOutput', CODEX_SUBAGENT_ITEM_TYPE].includes(
          item.type
        )
    : CODEX_TEXT_ITEM_TYPES.has(item.type) && codexItemBody(item) !== null
}

function codexProviderFrameActivity(
  method: string,
  payload: unknown,
  reasoningText?: string | null,
  observedAt?: number
): ProviderFrameActivityUpdate {
  const source = asPlainRecord(payload)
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
  const item = asPlainRecord(source?.item)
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
  // Every other item draws its own row, so its start only clears the last words.
  return textActivity(itemType === 'contextCompaction' ? NATIVE_CHAT_COMPACTING_ACTIVITY : null)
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
function claudeProviderFrameActivity(
  kind: string,
  payload: unknown,
  observedAt?: number
): ProviderFrameActivityUpdate {
  const source = asPlainRecord(payload)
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
  if (kind === 'message:system:compact_boundary') {
    return null
  }
  if (kind === 'message:system:status') {
    return textActivity(
      stringField(source, 'status') === 'compacting' ? NATIVE_CHAT_COMPACTING_ACTIVITY : null
    )
  }
  if (kind === 'message:system:control_request_progress' || kind === 'message:tool_progress') {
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
  let compacted = false
  return (kind, payload, observedAt) => {
    // Claude reports success seconds before the boundary whose row takes the line's place.
    if (
      kind === 'message:system:status' &&
      stringField(asPlainRecord(payload), 'compact_result') === 'success'
    ) {
      compacted = true
      return undefined
    }
    const update = claudeProviderFrameActivity(kind, payload, observedAt)
    // Work going on clears the line too, in case no boundary comes.
    if (compacted && (update !== undefined || isClaudeRetryClearingFrameKind(kind))) {
      compacted = false
      retrying = Boolean(update?.retry)
      return update ?? null
    }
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

/** Retain the current headline without materializing the full transcript. */
export function createCodexProviderActivityReader(): (
  method: string,
  payload: unknown,
  observedAt?: number,
  repeatedStart?: boolean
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
  return (method, payload, observedAt, repeatedStart = false) => {
    if (retrying && method !== 'error' && !isCodexModelWork(method, payload, repeatedStart)) {
      return undefined
    }
    if (
      method !== 'item/reasoning/summaryTextDelta' &&
      method !== 'item/reasoning/summaryPartAdded'
    ) {
      return settle(method, codexProviderFrameActivity(method, payload, undefined, observedAt))
    }
    const source = asPlainRecord(payload)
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
