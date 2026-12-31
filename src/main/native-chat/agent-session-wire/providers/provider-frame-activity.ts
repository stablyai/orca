import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import { normalizeOptionalField } from '#shared/agent-status/contracts/agent-status-field-normalization'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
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
import { isCodexConnectionFailure, isCodexServerOverloaded } from './codex-retry-details'
import { mapProviderRetryTurnActivity, parseRetryAttemptRatio } from './provider-retry-activity'
import { asPlainRecord } from '#shared/validation/plain-record'

const MAX_PROVIDER_ACTIVITY_LENGTH = 160

type ActivityText = string | null | undefined

export type ProviderFrameActivityUpdate =
  | Omit<AgentSessionTurnActivity, 'turnId'>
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

const CODEX_ITEM_ACTIVITY: Readonly<Record<string, string>> = {
  agentMessage: 'Drafting a response',
  plan: 'Updating the plan',
  reasoning: 'Thinking through the request',
  commandExecution: 'Running a command',
  fileChange: 'Editing files',
  mcpToolCall: 'Using an external tool',
  dynamicToolCall: 'Using an external tool',
  functionCallOutput: 'Reviewing tool results',
  collabAgentToolCall: 'Coordinating with another agent',
  subAgentActivity: 'Coordinating with another agent',
  webSearch: 'Searching the web',
  imageView: 'Inspecting an image',
  imageGeneration: 'Generating an image',
  enteredReviewMode: 'Reviewing changes',
  exitedReviewMode: 'Reviewing changes',
  contextCompaction: NATIVE_CHAT_COMPACTING_ACTIVITY,
  hookPrompt: 'Processing workspace guidance'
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
  return textActivity(itemType ? (CODEX_ITEM_ACTIVITY[itemType] ?? null) : null)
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

function claudeReplacesThinking(kind: string, payload: unknown): boolean {
  if (kind === 'message:assistant' || kind === 'message:stream_event:message_start') {
    return true
  }
  if (
    kind !== 'message:stream_event:content_block_start' &&
    kind !== 'message:stream_event:content_block_delta'
  ) {
    return false
  }
  const event = asPlainRecord(asPlainRecord(payload)?.event)
  const block = asPlainRecord(event?.content_block ?? event?.delta)
  // Hidden thinking can keep streaming empty deltas and signatures alongside the tally.
  return (
    block?.type === 'tool_use' ||
    block?.type === 'server_tool_use' ||
    Boolean(stringField(block, 'text') || stringField(block, 'thinking'))
  )
}

function claudeProviderFrameActivity(
  kind: string,
  payload: unknown,
  observedAt?: number
): ProviderFrameActivityUpdate {
  const source = asPlainRecord(payload)
  if (kind === 'message:system:thinking_tokens') {
    const count = source?.estimated_tokens
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
      return undefined
    }
    return {
      text: `Thinking… (~${formatContextTokenCount(count)} ${count === 1 ? 'token' : 'tokens'})`,
      estimatedThinkingTokens: count
    }
  }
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

/** Only clear the activity that the incoming frame supersedes. */
export function createClaudeProviderActivityReader(): (
  kind: string,
  payload: unknown,
  observedAt?: number
) => ProviderFrameActivityUpdate {
  let retrying = false
  let thinkingTokens: number | undefined
  return (kind, payload, observedAt) => {
    const update = claudeProviderFrameActivity(kind, payload, observedAt)
    if (retrying && !update) {
      if (!isClaudeRetryClearingFrameKind(kind)) {
        return undefined
      }
      retrying = false
      return null
    }
    if (thinkingTokens !== undefined) {
      if (update?.estimatedThinkingTokens === thinkingTokens) {
        return undefined
      }
      if (update === undefined && claudeReplacesThinking(kind, payload)) {
        thinkingTokens = undefined
        return null
      }
    }
    if (update !== undefined) {
      thinkingTokens = update?.estimatedThinkingTokens
      retrying = Boolean(update?.retry)
    }
    return update
  }
}

/** Retain the current headline without materializing the full transcript. */
export function createCodexProviderActivityReader(): (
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
