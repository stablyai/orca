import type { AgentSessionTurnRetryActivity } from '../../../../shared/agent-session/agent-session-wire'
import { normalizeOptionalField } from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import {
  NATIVE_CHAT_COMPACTING_ACTIVITY,
  formatNativeChatDuration
} from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { CodexActivityReplayGuard } from '../../../codex/structured/journal/codex-activity-replay-guard'
import { CodexActivityItems, type CodexActivityItem } from './codex-activity-items'
import {
  mapProviderRetryTurnActivity,
  codexRetryActivity,
  isCodexModelActivity,
  type ProviderRetryActivityResult
} from './provider-retry-activity'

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

const CODEX_ITEM_ACTIVITY: Readonly<Record<string, string>> = {
  functionCallOutput: 'Reviewing tool results',
  enteredReviewMode: 'Reviewing changes',
  exitedReviewMode: 'Reviewing changes',
  contextCompaction: NATIVE_CHAT_COMPACTING_ACTIVITY,
  hookPrompt: 'Processing workspace guidance'
}

function codexStartText(type: string | null, durationMs: unknown): ActivityText {
  if (type === 'sleep') {
    return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? `Waiting for ${formatNativeChatDuration(Math.ceil(durationMs / 1000))}`
      : 'Waiting'
  }
  return type && Object.hasOwn(CODEX_ITEM_ACTIVITY, type) ? CODEX_ITEM_ACTIVITY[type] : undefined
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

function updateSummary(
  entry: CodexActivityItem,
  method: string,
  source: Record<string, unknown>,
  index: number
): ActivityText {
  if (index !== entry.summary?.index) {
    entry.summary = { index, headline: '', complete: false }
    if (method === 'item/reasoning/summaryPartAdded') {
      return null
    }
  }
  const summary = entry.summary
  if (summary.complete || typeof source.delta !== 'string') {
    return undefined
  }
  const limit = MAX_PROVIDER_ACTIVITY_LENGTH * 2 + 16
  summary.headline += source.delta.slice(0, limit - summary.headline.length)
  const trimmed = summary.headline.trimStart()
  const line = trimmed.split(/\r?\n/, 1)[0]
  summary.complete =
    summary.headline.length === limit || /\r?\n/.test(trimmed) || /^\*\*.+\*\*/.test(line)
  if (line.startsWith('**') && !/\*\*.+\*\*/.test(line)) {
    return summary.complete ? providerActivityText(line.slice(2)) : undefined
  }
  return providerActivityText(line)
}

export function createCodexProviderActivityReader() {
  let items: CodexActivityItems | null = new CodexActivityItems()
  const finished = new CodexActivityReplayGuard()
  let visible: string | null = null
  let retry: ProviderRetryActivityResult | null = null

  function project(recovered = false): ProviderFrameActivityUpdate {
    if (retry && !recovered) {
      return undefined
    }
    const text = items?.text ?? null
    if (!retry && visible === text) {
      return undefined
    }
    retry = null
    visible = text
    return textActivity(text)
  }

  function read(
    method: string,
    payload: unknown,
    observedAt?: number
  ): ProviderFrameActivityUpdate {
    if (!items) {
      return undefined
    }
    if (method === 'error') {
      const update = codexRetryActivity(payload, observedAt)
      if (update) {
        retry = update
        return update
      }
      items = null
      return project(true)
    }
    if (method === 'thread/compacted') {
      for (const id of items.compactions()) {
        items.delete(id)
        finished.add(id)
      }
      return project()
    }
    if (!method.startsWith('item/')) {
      return undefined
    }
    const source = record(payload)
    const item = record(source?.item)
    const start = method === 'item/started'
    const id =
      start || method === 'item/completed' ? stringField(item, 'id') : stringField(source, 'itemId')
    if (!source || !id) {
      return undefined
    }
    if (method === 'item/completed') {
      finished.add(id)
      return items.delete(id) ? project() : undefined
    }
    const type = stringField(item, 'type')
    const recovered = retry !== null && isCodexModelActivity(method, type, source.delta)
    const summary =
      method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/summaryPartAdded'
    let text = start ? codexStartText(type, item?.durationMs) : undefined
    if (!text && !summary && method !== 'item/mcpToolCall/progress' && !recovered) {
      return undefined
    }
    const previous = items.get(id)
    if ((previous && start) || (!previous && finished.has(id))) {
      return undefined
    }
    const entry: CodexActivityItem = previous ?? {}
    if (summary) {
      const index = source.summaryIndex ?? 0
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < (entry.summary?.index ?? 0)
      ) {
        return undefined
      }
      text = updateSummary(entry, method, source, index)
    } else if (start) {
      entry.compaction = type === 'contextCompaction'
    } else if (method === 'item/mcpToolCall/progress') {
      text = providerActivityText(source.message)
    }
    if ((previous || !entry.summary) && (text === undefined || text === (entry.text ?? null))) {
      return recovered ? project(true) : undefined
    }
    items.update(id, entry, text)
    return project(recovered)
  }
  read.failed = () => items === null
  read.retry = () => retry
  return read
}
