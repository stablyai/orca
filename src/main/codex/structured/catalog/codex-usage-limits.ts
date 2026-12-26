import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  codexUsageLimitFromSnapshot,
  type CodexRolloutRateLimitsSnapshot
} from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage
} from '../../app-server/codex-structured-thread-facts'
import { CODEX_SESSION_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type { CodexRefillTurn } from '../launch/codex-refill-login'
import { noteCodexRefusal } from '../../../rate-limits/providers/codex/codex-allowance'

const RATE_LIMITS_UPDATED = 'notification:account/rateLimits/updated'
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 24 * 60 * 60 * 1000
/** Codex's error text: "try again at 3:05 PM." today, else "try again at Jan 2nd, 2027 3:05 PM.",
 *  in its own local time and to the minute. */
const TRY_AGAIN_AT =
  /\btry again at (?:([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([ap]m)\./i

/** The reset Codex's error text names; undefined unless it reads exactly as a time still to come. */
export function codexUsageLimitResetFromText(
  text: string,
  now: number,
  failureAt = now
): number | undefined {
  const match = TRY_AGAIN_AT.exec(text)
  if (!match) {
    return undefined
  }
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem] = match
  const hour = Number(hourText)
  const minute = Number(minuteText)
  if (hour < 1 || hour > 12 || minute > 59) {
    return undefined
  }
  const failureDate = new Date(failureAt)
  const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : failureDate.getMonth()
  const day = dayText ? Number(dayText) : failureDate.getDate()
  const year = yearText ? Number(yearText) : failureDate.getFullYear()
  if (month < 0) {
    return undefined
  }
  const localHour = (hour % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
  const wall = Date.UTC(year, month, day, localHour, minute)
  const offsets = new Set([
    new Date(wall - DAY_MS).getTimezoneOffset(),
    new Date(wall + DAY_MS).getTimezoneOffset()
  ])
  let reset = Infinity
  for (const offset of offsets) {
    const at = new Date(wall + offset * 60_000)
    if (
      at.getFullYear() !== year ||
      at.getMonth() !== month ||
      at.getDate() !== day ||
      at.getHours() !== localHour ||
      at.getMinutes() !== minute
    ) {
      continue
    }
    // The text drops seconds. Resolve the minute at failure time so replay cannot choose a later fold.
    const minuteEnd = at.getTime() + 60_000
    if (minuteEnd > failureAt) {
      reset = Math.min(reset, minuteEnd)
    }
  }
  return reset > now ? usageLimitResetsAt(reset, now) : undefined
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

export class CodexUsageLimits {
  private snapshot: CodexRolloutRateLimitsSnapshot = {}
  private rejectedPool = false
  private otherPool = false
  private readonly reportedResets = new Map<number, number>()

  constructor(
    private readonly now: () => number = Date.now,
    /** Codex's text names a time in its own zone: read it only when that zone is this machine's. */
    private readonly localClock = false,
    private readonly refillTurn?: (threadId: string, turnId: string) => CodexRefillTurn | undefined
  ) {}

  /** Consume usage reports without journaling them as generic frames. */
  observe(kind: string, payload: unknown): boolean {
    if (kind !== RATE_LIMITS_UPDATED) {
      if (kind === 'notification:account/updated') {
        this.snapshot = {}
        this.endTurn()
      }
      return false
    }
    const update = record(record(payload)?.rateLimits)
    this.reportedResets.clear()
    if (!update || (update.limitId != null && update.limitId !== 'codex')) {
      this.otherPool = true
      return true
    }
    for (const position of ['primary', 'secondary'] as const) {
      const raw = record(update[position])
      if (raw) {
        const minutes = raw.windowDurationMins
        if (update.limitId === 'codex' && raw.usedPercent === 100) {
          this.rejectedPool = true
        }
        if (
          update.limitId === 'codex' &&
          raw.usedPercent === 100 &&
          typeof minutes === 'number' &&
          (raw.resetsAt == null ||
            (typeof raw.resetsAt === 'number' && Number.isSafeInteger(raw.resetsAt)))
        ) {
          if (this.reportedResets.has(minutes)) {
            this.reportedResets.delete(minutes)
          } else {
            this.reportedResets.set(minutes, (raw.resetsAt ?? 0) * 1000)
          }
        }
        this.snapshot[position] = {
          ...this.snapshot[position],
          ...('usedPercent' in raw && { usedPercent: raw.usedPercent }),
          ...('resetsAt' in raw && { resetsAt: raw.resetsAt }),
          ...('windowDurationMins' in raw && { minutes: raw.windowDurationMins })
        }
      } else if (update[position] === null) {
        this.snapshot[position] = null
      }
    }
    if (update.planType != null) {
      this.snapshot.planType = update.planType
    }
    if (update.rateLimitReachedType !== undefined) {
      this.snapshot.reached = update.rateLimitReachedType
    }
    return true
  }

  endTurn(): void {
    this.rejectedPool = false
    this.otherPool = false
    this.reportedResets.clear()
  }

  failure(payload: unknown, failureAt?: number, threadId = '', turnId = '') {
    const info = readCodexErrorInfo(payload)
    if (info?.error !== 'usageLimitExceeded') {
      return null
    }
    const message = readCodexErrorMessage(payload)
    const additional = readCodexErrorAdditionalDetails(payload)
    const text = [message, additional && additional !== message ? additional : null]
      .filter((part): part is string => part !== null)
      .join('\n')
    const now = this.now()
    const limit = codexUsageLimitFromSnapshot(
      this.snapshot,
      now,
      this.localClock ? codexUsageLimitResetFromText(text, now, failureAt) : undefined
    )
    // Partial reports, inferred durations and text-only resets can schedule a timer, but cannot prove a refill.
    const turn = this.refillTurn?.(threadId, turnId)
    if (
      turn &&
      (turn.listed || CODEX_SESSION_OPTION_CATALOG.models.some((m) => m.id === turn.model)) &&
      !/^(?:auto|default)$|(?:^|-)spark(?:-|$)/i.test(turn.model)
    ) {
      const blockers = limit && 'blockers' in limit ? limit.blockers : undefined
      // The guarded turn can disprove its grant before any window reports exhaustion.
      if (blockers?.length || (turn.usedAllowance && !this.otherPool)) {
        noteCodexRefusal(turn.login, failureAt ?? now)
      }
      for (const blocker of blockers ?? []) {
        if (blocker.provider === 'codex' && blocker.scope === 'window' && this.rejectedPool) {
          blocker.reported = {
            binding: turn.binding,
            model: turn.model,
            ...((this.otherPool ||
              this.reportedResets.get(blocker.minutes) !== (blocker.resetsAt ?? 0)) && {
              inexact: true
            })
          }
        }
      }
    }
    return agentSessionFailureFact('usageLimitReached', {
      ...(limit ? { usageLimit: limit } : {}),
      detail: providerDiagnostic(text, 'person')
    })
  }
}
