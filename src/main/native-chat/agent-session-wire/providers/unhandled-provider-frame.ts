import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'
import {
  codexModelRerouteText,
  readCodexModelReroute
} from '#shared/native-chat/transcript/notices/codex-model-reroute'
import { CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND } from '#shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import {
  boundPayload,
  CODEX_AUTO_REVIEW_DENIAL_FRAME_LIMITS,
  PROVIDER_FRAME_PAYLOAD_LIMITS,
  type JournalPayloadLimits
} from '../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  codexGoalRowText,
  codexThreadGoalState
} from '../../../codex/structured/journal/codex-goal-journal-rows'
import { readCodexAutoReviewDenial } from '#shared/agent-session/requests/approvals/codex-auto-review-denial'
import { classifyProviderFrame } from './provider-frame-disposition'
import { hookOutcomeRowBody } from '#shared/agent-session/journal/agent-session-hook-outcome'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'

export type UnhandledProviderFrameJournalItem = {
  body: AgentJournalPlainStatusItem
  identity?: AgentJournalItemIdentity
  turnScope?: AgentJournalTurnScope
  refusedPrompt?: true
  /** Failures/warnings/hook refusals bypass timeline row caps. */
  classification: 'timeline-substantive' | 'error-surface'
}

export type UnhandledProviderFrameJournalItemOptions = {
  /** Translator-only facts decide failure, e.g. whether the user stopped a Claude result. */
  reportsFailure?: boolean
}

function serializeProviderPayload(payload: unknown): string {
  try {
    const serialized = JSON.stringify(payload)
    return serialized === undefined ? String(payload) : serialized
  } catch (error) {
    return `[unserializable payload: ${errorMessage(error)}]`
  }
}

/** Prefer specific human sentences, including one-level warning wrappers. */
const MESSAGE_KEYS = [
  'message',
  'text',
  'warning',
  'detail',
  'description',
  'reason',
  'error'
] as const

function directReadableMessage(payload: unknown): string | null {
  if (typeof payload === 'string') {
    return payload.trim() || null
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return null
  }
  const record = payload as Record<string, unknown>
  for (const key of MESSAGE_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }
  return null
}

export function readableProviderFrameText(payload: unknown): string | null {
  const direct = directReadableMessage(payload)
  if (direct || typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return direct
  }
  const record = payload as Record<string, unknown>
  for (const key of MESSAGE_KEYS) {
    const nested = directReadableMessage(record[key])
    if (nested) {
      return nested
    }
  }
  return null
}

function hookText(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null
}

/** Prompt-hook refusals need rows; other hooks already surface through tool results. */
function codexHookOutcomeRow(payload: unknown): AgentJournalPlainStatusItem | null {
  const run = isPlainRecord(payload) && isPlainRecord(payload.run) ? payload.run : null
  const status = run?.eventName === 'userPromptSubmit' ? run.status : null
  const entries: unknown[] = Array.isArray(run?.entries) ? run.entries : []
  const details = entries.flatMap((entry) => {
    const text = isPlainRecord(entry) && entry.kind !== 'context' ? hookText(entry.text) : null
    return text ? [text] : []
  })
  return status === 'blocked' || status === 'stopped' ? hookOutcomeRowBody(status, details) : null
}

/** A PostCompact hook's message to the person; other successful hooks stay silent. */
function codexCompactHookWarningRow(
  payload: unknown
): Pick<UnhandledProviderFrameJournalItem, 'body' | 'identity'> | null {
  if (!isPlainRecord(payload) || !isPlainRecord(payload.run)) {
    return null
  }
  const { threadId, turnId, run } = payload
  if (run.eventName !== 'postCompact' || run.status !== 'completed') {
    return null
  }
  const entries: unknown[] = Array.isArray(run.entries) ? run.entries : []
  const warnings = entries.flatMap((entry) => {
    const text = isPlainRecord(entry) && entry.kind === 'warning' ? hookText(entry.text) : null
    return text ? [text] : []
  })
  return warnings.length > 0
    ? {
        body: {
          kind: 'status',
          tone: 'warning',
          presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
          text: warnings.join('\n')
        },
        identity: {
          provider: 'orca',
          clientMessageId: `compact-hook:codex:${JSON.stringify([threadId, turnId, run.id, run.startedAt])}`
        }
      }
    : null
}

/** A Stop hook's message Codex passed to the agent, which goes on working because of it. */
function codexHookPromptRow(payload: unknown): AgentJournalPlainStatusItem | null {
  const fragments: unknown[] =
    isPlainRecord(payload) && Array.isArray(payload.fragments) ? payload.fragments : []
  const reasons = fragments.flatMap((fragment) => {
    const text = isPlainRecord(fragment) ? hookText(fragment.text) : null
    return text ? [text] : []
  })
  return reasons.length > 0 ? hookOutcomeRowBody('sent-back', [reasons.join('\n')]) : null
}

/** Keep readable fallback text whole; clients render only frames carrying a sentence. */
export function unhandledProviderFrameJournalItem(
  provider: string,
  kind: string,
  payload: unknown,
  limits: JournalPayloadLimits = PROVIDER_FRAME_PAYLOAD_LIMITS,
  options: UnhandledProviderFrameJournalItemOptions = {}
): UnhandledProviderFrameJournalItem | null {
  // Match native warning rows: uncapped, without raw-frame disclosure.
  const hook =
    provider === 'codex' && kind === 'notification:hook/completed'
      ? codexHookOutcomeRow(payload)
      : null
  if (hook) {
    return {
      body: hook,
      refusedPrompt: true,
      classification: 'error-surface',
      // Refused Codex prompts are never echoed, so no message can anchor this row.
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  }
  const compactWarning =
    provider === 'codex' && kind === 'notification:hook/completed'
      ? codexCompactHookWarningRow(payload)
      : null
  if (compactWarning) {
    // A reconnect replays the notification, so the hook's run names the row.
    return { ...compactWarning, classification: 'error-surface' }
  }
  const hookPrompt =
    provider === 'codex' && kind === 'item:hookPrompt' ? codexHookPromptRow(payload) : null
  if (hookPrompt) {
    return { body: hookPrompt, classification: 'timeline-substantive' }
  }
  const classification =
    options.reportsFailure === true
      ? 'error-surface'
      : classifyProviderFrame(provider, kind, payload)
  if (
    classification === 'stream-into-item' ||
    classification === 'status-chrome' ||
    classification === 'suppressed-benign'
  ) {
    return null
  }
  // Lead with the provider sentence; raw opcodes are unreadable protocol noise.
  const method = kind.startsWith('notification:') ? kind.slice('notification:'.length) : kind
  const isModelReroute = provider === 'codex' && method === 'model/rerouted'
  const modelReroute = isModelReroute ? readCodexModelReroute(payload) : null
  if (isModelReroute && !modelReroute) {
    return null
  }
  const denial =
    provider === 'codex' && method === 'item/autoApprovalReview/completed'
      ? readCodexAutoReviewDenial(payload)
      : null
  const serialized = serializeProviderPayload(payload)
  const bounded = boundPayload(
    serialized,
    denial?.event ? CODEX_AUTO_REVIEW_DENIAL_FRAME_LIMITS : limits
  )
  const compaction =
    provider === 'codex' && (method === 'thread/compacted' || method === 'item:contextCompaction')
  const presentation = compaction
    ? 'compaction'
    : modelReroute
      ? AGENT_SESSION_TURN_NOTICE_PRESENTATION
      : undefined
  const noticeTone =
    provider === 'codex'
      ? method === 'deprecationNotice' || modelReroute !== null
        ? 'notice'
        : [
              'warning',
              'guardianWarning',
              'configWarning',
              'item/autoApprovalReview/completed'
            ].includes(method)
          ? 'warning'
          : undefined
      : undefined
  const tone = noticeTone ?? (classification === 'error-surface' ? 'error' : undefined)
  let message = readableProviderFrameText(payload)
  if (
    provider === 'codex' &&
    (method === 'configWarning' || method === 'deprecationNotice') &&
    typeof payload === 'object' &&
    payload !== null
  ) {
    const record = payload as Record<string, unknown>
    message =
      [record.summary, record.details]
        .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
        .join('\n\n') || message
  }
  if (provider === 'claude' && kind === CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND) {
    const content =
      typeof payload === 'object' && payload !== null && 'content' in payload
        ? payload.content
        : null
    message = typeof content === 'string' && content.trim() ? content.trim() : message
  }
  if (denial) {
    message = `Codex's automatic review denied: ${denial.summary}${denial.rationale ? `\n\n${denial.rationale}` : ''}`
  }
  const goalText = provider === 'codex' ? codexGoalRowText(method, payload) : null
  const threadGoal = provider === 'codex' ? codexThreadGoalState(method, payload) : null
  return {
    body: {
      kind: 'status',
      text: compaction
        ? 'Context compacted'
        : goalText ||
          (modelReroute ? codexModelRerouteText(modelReroute) : null) ||
          message ||
          `${provider} · ${kind}`,
      ...(presentation ? { presentation } : {}),
      ...(tone ? { tone } : {}),
      providerFrame: { provider, kind, payload: bounded },
      ...(threadGoal ? { threadGoal } : {})
    },
    classification: classification === 'error-surface' ? 'error-surface' : 'timeline-substantive'
  }
}
