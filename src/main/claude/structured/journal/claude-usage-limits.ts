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
  usageLimitResetsAt,
  type AgentSessionUsageLimit,
  type AgentSessionUsageLimitWindow
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentTurnFailure } from '../../../../shared/agent-status/lifecycle/main-agent-status'
import type { ClaudeOpenTurn } from '../turns/claude-open-turn'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import { claudeLimitLine } from './claude-limit-line'

const CLAUDE_LIMIT_WINDOWS: Record<string, AgentSessionUsageLimitWindow> = {
  five_hour: 'session',
  seven_day: 'weekly',
  seven_day_fable: 'weeklyModel',
  seven_day_opus: 'weeklyModel',
  seven_day_sonnet: 'weeklyModel',
  seven_day_overage_included: 'weeklyModel',
  overage: 'credits'
}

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
    ...(limit.window || limit.resetsAt ? { usageLimit: limit } : {}),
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
}

// Account observations outlive turns because unchanged rejection notifications are throttled.
// `at` is when the frame was observed: a transcript row read back after its reset still reads its
// "resets 3am" as the morning it was written, not the next one.
export class ClaudeUsageLimits {
  private readonly rejected = new Map<string, number | null>()

  /** An open command's own set records which limits rejected it while it ran. */
  observe(message: Record<string, unknown>, at: number, attempt?: Set<string>): void {
    if (message.type === 'rate_limit_event') {
      this.record(claudeRecord(message.rate_limit_info), at, attempt)
    }
  }

  assistant(
    message: Record<string, unknown>,
    at: number,
    turn?: ClaudeOpenTurn
  ): ClaudeUsageLimitRow | null {
    if (message.type !== 'assistant') {
      return null
    }
    const typed = claudeText(message.api_error)
    const text = messageText(message)
    const pooled = claudePooledUsageLimit(text, at)
    const line = message.error === 'rate_limit' && !typed ? claudeLimitLine(text, at) : null
    // A login failure is an explicit cause, even though it carries no api_error.
    const cause =
      typed === 'usage_limit_reached' || pooled || line
        ? 'quota'
        : typed || message.error === 'authentication_failed'
          ? 'other'
          : 'untyped'
    if (cause === 'quota') {
      this.record(claudeRecord(claudeRecord(message.api_error_params)?.rate_limit_info), at)
    }
    const refused = message.error === 'rate_limit' || cause === 'quota'
    const root = message.parent_tool_use_id == null
    const decision = !typed && root ? (turn?.usageLimitEvidence?.cause ?? cause) : cause
    const row =
      decision !== 'other' && refused
        ? this.row(at, text, decision === 'quota', pooled ?? undefined, line ?? undefined)
        : null
    if (root && turn?.isOpen && (cause !== 'untyped' || (refused && decision === 'untyped'))) {
      turn.usageLimitEvidence = { cause: row ? 'quota' : cause }
    }
    return row
  }

  result(
    message: Record<string, unknown>,
    at: number,
    failed: boolean,
    evidence: ClaudeUsageLimitEvidence | null,
    compactionFailure?: { detail?: ProviderDiagnostic; rejections: ReadonlySet<string> }
  ): ClaudeUsageLimitRow | null {
    if (!failed && !compactionFailure) {
      return null
    }
    const status = message.api_error_status
    const resultText = claudeText(message.result) ?? ''
    const answered = failed && (status == null || status === 429)
    const pooled = answered ? claudePooledUsageLimit(resultText, at) : null
    if (pooled) {
      return this.row(at, resultText, true, pooled)
    }
    // The CLI's limit line never outranks a cause the turn already typed, such as a login failure.
    if (evidence?.cause === 'other') {
      return null
    }
    const line = answered ? claudeLimitLine(resultText, at) : null
    if (line) {
      return this.row(at, resultText, true, undefined, line)
    }
    const reason = claudeText(message.terminal_reason)
    const limited =
      evidence?.cause === 'quota' ||
      (evidence?.cause === 'untyped' &&
        (status == null || status === 429) &&
        (reason === null || LIMIT_TERMINAL_REASONS.includes(reason))) ||
      // Only a rejection received during this command can explain its failure; older ones are context.
      (compactionFailure !== undefined &&
        this.rejecting(compactionFailure.rejections, at) &&
        (status == null || status === 429) &&
        (reason === null || LIMIT_TERMINAL_REASONS.includes(reason) || reason === 'blocking_limit'))
    if (!limited) {
      return null
    }
    return this.row(
      at,
      compactionFailure?.detail?.text ?? claudeText(message.result) ?? '',
      evidence?.cause === 'quota'
    )
  }

  private record(info: Record<string, unknown> | null, at: number, attempt?: Set<string>): void {
    if (!info) {
      return
    }
    const type = claudeText(info.rateLimitType) ?? 'unknown'
    const overage =
      info.overageStatus === 'allowed' ||
      info.overageStatus === 'allowed_warning' ||
      info.isUsingOverage === true ||
      info.overageInUse === true
    if (info.status === 'rejected' && !overage) {
      const seconds = info.resetsAt
      const resetsAt =
        typeof seconds === 'number' ? usageLimitResetsAt(seconds * 1000, at) : undefined
      this.rejected.set(type, resetsAt ?? null)
      attempt?.add(type)
    } else if (info.status === 'allowed' || info.status === 'allowed_warning' || overage) {
      this.rejected.delete(type)
      attempt?.delete(type)
    }
  }

  /** A limit this attempt saw rejecting must still be rejecting; an older one cannot stand in. */
  private rejecting(attempt: ReadonlySet<string>, at: number): boolean {
    this.expire(at)
    return [...attempt].some((type) => this.rejected.has(type))
  }

  private expire(at: number): void {
    for (const [type, resetsAt] of this.rejected) {
      if (resetsAt !== null && resetsAt <= at) {
        this.rejected.delete(type)
      }
    }
  }

  /** All rejecting limits must reset before requests can resume. */
  private limit(at: number): AgentSessionUsageLimit | null {
    this.expire(at)
    if (this.rejected.size === 0) {
      return null
    }
    const windows = new Set([...this.rejected.keys()].map((type) => CLAUDE_LIMIT_WINDOWS[type]))
    const window = windows.size === 1 ? [...windows][0] : undefined
    const resets = [...this.rejected.values()].filter((reset): reset is number => reset !== null)
    const resetsAt = resets.length === this.rejected.size ? Math.max(...resets) : undefined
    return { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) }
  }

  private row(
    at: number,
    providerText: string,
    typed = false,
    named?: AgentSessionUsageLimit,
    /** The CLI's limit line: a typed rejection's exact reset outranks its minute-rounded one. */
    line?: AgentSessionUsageLimit
  ): ClaudeUsageLimitRow | null {
    // The pool's own earliest reset outranks an older rejection still cached for this account.
    const cached = named?.resetsAt !== undefined ? null : this.limit(at)
    const limit = cached ? { ...line, ...cached } : (named ?? line ?? null)
    if (!limit && !typed) {
      return null
    }
    return {
      kind: 'status',
      tone: 'warning',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', {
          ...(limit && (limit.window || limit.resetsAt) ? { usageLimit: limit } : {}),
          detail: providerDiagnostic(providerText, 'person')
        }),
        { agentName: 'Claude', provider: 'claude', surface: 'row' }
      )
    }
  }
}
