import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { ClaudeStartedSend } from '../claude-structured-dispatch-state'
import { claudeSessionStateEndsTurn } from '../turns/claude-session-state-turn-over'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionFailureFact,
  type ProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentSessionFailureRowWords
} from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  usageLimitFromBlockers,
  usageLimitResetsAt,
  type AgentSessionUsageLimit,
  type AgentSessionUsageLimitBlocker
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentTurnFailure } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import { claudeLimitLine } from './claude-limit-line'

type ClaudeScope = Extract<AgentSessionUsageLimitBlocker, { provider: 'claude' }>['scope']
const CLAUDE_LIMIT_SCOPES = new Map<string, ClaudeScope>([
  ['five_hour', '5h'],
  ['seven_day', '7d'],
  ['seven_day_opus', 'ordinaryWeekly'],
  ['seven_day_sonnet', 'ordinaryWeekly'],
  ['seven_day_overage_included', 'fableWeekly'],
  ['overage', 'credits']
])

const UNTRACKED_REJECTION = Symbol('untracked Claude rejection')
const MAX_TRACKED_REJECTIONS = 16
type RejectionKey = string | typeof UNTRACKED_REJECTION
type Rejections = Map<RejectionKey, number | undefined>

const LIMIT_TERMINAL_REASONS = ['api_error']

// A pool of Claude accounts answers 429 in prose once all of them are spent; no rate_limit_event or
// typed api_error comes with it.
const POOLED_LIMIT = /all available accounts have exhausted a shared session or weekly usage limit/i
const POOLED_RESET = /earliest reset at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)/i

/** The limit a pooled-accounts 429 names, with its earliest reset when given; null for other text. */
export function claudePooledUsageLimit(text: string, now: number): AgentSessionUsageLimit | null {
  if (!POOLED_LIMIT.test(text)) {
    return null
  }
  const at = POOLED_RESET.exec(text)?.[1]
  const resetsAt = at ? usageLimitResetsAt(Date.parse(at), now) : undefined
  return resetsAt ? { resetsAt } : {}
}

/** A terminal Claude's StopFailure `rate_limit`: a usage limit when its message is the CLI's own
 *  limit line, else a failed response. Other errors are not worded here. */
export function claudeStopFailureFact(
  failure: AgentTurnFailure | undefined,
  now: number
): AgentSessionFailureFact | null {
  if (failure?.error !== 'rate_limit') {
    return null
  }
  const text = failure.message ?? ''
  const detail = providerDiagnostic(text, 'person')
  const limit = claudePooledUsageLimit(text, now) ?? claudeLimitLine(text, now)
  if (!limit) {
    return agentSessionFailureFact('providerResponseFailed', { detail })
  }
  return agentSessionFailureFact('usageLimitReached', {
    usageLimit: limit,
    detail
  })
}

export type ClaudeUsageLimitRow = AgentSessionFailureRowWords & {
  kind: 'status'
  tone: 'warning'
}

function messageText(message: Record<string, unknown>): string {
  const content = claudeRecord(message.message)?.content
  return Array.isArray(content)
    ? content
        .flatMap((part) => {
          const value = claudeRecord(part)
          return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : []
        })
        .join('\n')
    : ''
}

export type ClaudeUsageLimitEvidence = {
  cause: 'quota' | 'other' | 'untyped'
  refusal?: ClaudeUsageLimitRow
  general?: AgentSessionUsageLimit
  admitted?: AgentSessionUsageLimit
}

// Unchanged account observations are throttled and do not establish a later attempt's cause.
export class ClaudeUsageLimits {
  private readonly attempts = new WeakMap<object, Rejections>()

  private pending: { userItemId: string; token: object } | undefined

  adoptAttempt(turn: object, userItemId: string): void {
    if (this.pending?.userItemId === userItemId) {
      this.attempts.set(turn, this.rejections(this.pending.token))
    }
    this.clearPending()
  }

  clearPending(): void {
    this.pending = undefined
  }

  observe(
    message: Record<string, unknown>,
    at: number,
    attempt?: object,
    startedSend?: ClaudeStartedSend
  ): void {
    if (!isRootClaudeFrame(message)) {
      return
    }
    const userItemId = startedSend && agentJournalSubmissionKey(startedSend.clientMessageId)
    if (
      message.type === 'result' ||
      claudeSessionStateEndsTurn(message) ||
      (userItemId && this.pending?.userItemId !== userItemId)
    ) {
      this.clearPending()
    }
    if (message.type !== 'rate_limit_event') {
      return
    }
    const openUserItemId = attempt && 'userItemId' in attempt ? attempt.userItemId : undefined
    if (userItemId && userItemId !== openUserItemId) {
      this.pending ??= { userItemId, token: {} }
      attempt = this.pending.token
    }
    if (attempt) {
      this.record(this.rejections(attempt), claudeRecord(message.rate_limit_info), at)
    }
  }

  private rejections(attempt?: object): Rejections {
    const existing = attempt && this.attempts.get(attempt)
    if (existing) {
      return existing
    }
    const rejections: Rejections = new Map()
    if (attempt) {
      this.attempts.set(attempt, rejections)
    }
    return rejections
  }

  assistant(
    message: Record<string, unknown>,
    at: number,
    turn?: Pick<ClaudeOpenTurn, 'usageLimitAttempt' | 'isOpen' | 'usageLimitEvidence'>
  ): ClaudeUsageLimitRow | null {
    if (message.type !== 'assistant') {
      return null
    }
    const typed = claudeText(message.api_error)
    const text = messageText(message)
    const pooled = message.error ? claudePooledUsageLimit(text, at) : null
    const line = message.error === 'rate_limit' && !typed ? claudeLimitLine(text, at) : null
    const cause =
      typed === 'usage_limit_reached'
        ? 'quota'
        : typed || message.error === 'authentication_failed'
          ? 'other'
          : pooled || line
            ? 'quota'
            : 'untyped'
    const root = isRootClaudeFrame(message)
    const evidence = root ? turn?.usageLimitEvidence : null
    const previous = evidence?.cause
    const decision =
      !typed && (previous === 'other' || cause === 'untyped') ? (previous ?? cause) : cause
    const rejections = this.rejections(root ? turn?.usageLimitAttempt : undefined)
    const refused = message.error === 'rate_limit' || cause === 'quota'
    if (decision !== 'other' && refused && !pooled) {
      this.record(
        rejections,
        claudeRecord(claudeRecord(message.api_error_params)?.rate_limit_info),
        at
      )
    }
    const general = pooled ?? evidence?.general ?? (line && !line.blockers ? line : undefined)
    const limit =
      decision === 'other' || !refused
        ? null
        : (general ?? this.limit(rejections, at, line) ?? (decision === 'quota' ? {} : null))
    const row = limit ? this.row(text, limit) : null
    if (root && turn?.isOpen && (cause !== 'untyped' || refused)) {
      turn.usageLimitEvidence = {
        cause: row ? 'quota' : decision,
        ...(row ? { refusal: row } : {}),
        ...(evidence?.admitted ? { admitted: evidence.admitted } : {}),
        ...(row && general ? { general } : {})
      }
    }
    return row
  }

  result(
    message: Record<string, unknown>,
    at: number,
    failed: boolean,
    evidence: ClaudeUsageLimitEvidence | null,
    compactionFailure?: { detail?: ProviderDiagnostic },
    attempt?: object
  ): ClaudeUsageLimitRow | null {
    if ((!failed && !compactionFailure) || evidence?.cause === 'other') {
      return null
    }
    const status = message.api_error_status
    const resultText = claudeText(message.result) ?? ''
    const answered = status == null || status === 429
    const line = answered ? claudeLimitLine(resultText, at) : null
    const general = (answered && claudePooledUsageLimit(resultText, at)) || evidence?.general
    if (general) {
      return this.row(resultText, general)
    }
    const limit = line && !line.blockers ? line : this.limit(this.rejections(attempt), at, line)
    const reason = claudeText(message.terminal_reason)
    const ambiguous = answered && (reason === null || LIMIT_TERMINAL_REASONS.includes(reason))
    const limited =
      line ||
      evidence?.cause === 'quota' ||
      (evidence?.cause === 'untyped' && ambiguous) ||
      (compactionFailure && limit && (ambiguous || (answered && reason === 'blocking_limit')))
    const usageLimit =
      limit ??
      line ??
      evidence?.refusal?.failure.usageLimit ??
      (evidence?.cause === 'quota' ? {} : null)
    return limited && usageLimit
      ? this.row(compactionFailure?.detail?.text ?? resultText, usageLimit)
      : null
  }

  private record(rejections: Rejections, info: Record<string, unknown> | null, at: number): void {
    if (!info) {
      return
    }
    const raw = info.rateLimitType
    const scope = typeof raw === 'string' ? CLAUDE_LIMIT_SCOPES.get(raw) : undefined
    const key = typeof raw === 'string' && raw.length <= 128 ? raw : UNTRACKED_REJECTION
    const overage =
      info.overageStatus === 'allowed' ||
      info.overageStatus === 'allowed_warning' ||
      info.isUsingOverage === true ||
      info.overageInUse === true
    if (info.status === 'rejected' && !overage) {
      const seconds = info.resetsAt
      const resetsAt =
        typeof seconds === 'number' ? usageLimitResetsAt(seconds * 1000, at) : undefined
      if (
        key === UNTRACKED_REJECTION ||
        (!scope && !rejections.has(key) && rejections.size >= MAX_TRACKED_REJECTIONS)
      ) {
        rejections.set(UNTRACKED_REJECTION, undefined)
      } else {
        rejections.set(key, resetsAt)
      }
    } else if (
      key !== UNTRACKED_REJECTION &&
      (info.status === 'allowed' || info.status === 'allowed_warning' || overage)
    ) {
      rejections.delete(key)
    }
  }

  private limit(rejections: Rejections, at: number, line: AgentSessionUsageLimit | null) {
    for (const [key, reset] of rejections) {
      if (reset !== undefined && reset <= at) {
        rejections.delete(key)
      }
    }
    const scope = line?.blockers?.[0]?.scope
    if (scope === '5h' || scope === '7d' || scope === 'fableWeekly') {
      const key =
        scope === '5h' ? 'five_hour' : scope === '7d' ? 'seven_day' : 'seven_day_overage_included'
      rejections.set(key, rejections.get(key) ?? line?.resetsAt)
    }
    if (rejections.size === 0) {
      return null
    }
    const buckets = [...rejections].map(([key, resetsAt]) => ({
      provider: 'claude',
      scope: typeof key === 'string' ? CLAUDE_LIMIT_SCOPES.get(key) : undefined,
      resetsAt
    }))
    if (buckets.some(({ scope }) => scope === undefined)) {
      const resets = [...rejections.values()]
      return resets.every((reset) => reset !== undefined) ? { resetsAt: Math.max(...resets) } : {}
    }
    // A scope waits for the latest active reset, with any unknown reset keeping it unresolved.
    return usageLimitFromBlockers(buckets)
  }

  private row(providerText: string, usageLimit: AgentSessionUsageLimit): ClaudeUsageLimitRow {
    return {
      kind: 'status',
      tone: 'warning',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          usageLimit,
          detail: providerDiagnostic(providerText, 'person')
        }),
        { agentName: 'Claude', provider: 'claude', surface: 'row' }
      )
    }
  }
}
