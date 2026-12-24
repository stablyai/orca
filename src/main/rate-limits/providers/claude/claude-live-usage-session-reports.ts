import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameClaudeUsageReset, isSameClaudeUsageWindow } from './claude-usage-window'

export type ClaudeLiveUsageWindowKind = 'session' | 'weekly'

type ResetWindow = { resetsAt: number; adoptedBy: Set<string> }

type SessionReport = {
  configDir: string | null
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  sessionObservedAt: number | null
  weeklyObservedAt: number | null
  apiDurationMs?: number
}

function resetWindowKey(configDir: string | null, kind: ClaudeLiveUsageWindowKind): string {
  return JSON.stringify([configDir, kind])
}

// Bounds memory to recently posting sessions; an evicted one needs one more post before changes count.
const MAX_TRACKED_CLAUDE_SESSIONS = 64

// A session learns quota only from its own API responses, so its reports are ordered while sessions' are not.
export class ClaudeLiveUsageSessionReports {
  private readonly lastBySession = new Map<string, SessionReport>()
  // Keyed by account and window kind; each account keeps its reset until that window ends.
  private readonly resetByWindow = new Map<string, ResetWindow>()

  private pruneExpiredResets(now: number): void {
    for (const [key, reset] of this.resetByWindow) {
      if (reset.resetsAt <= now) {
        this.resetByWindow.delete(key)
      }
    }
  }

  private lastReport(sessionId: string | null, configDir: string | null): SessionReport | null {
    const last = sessionId === null ? undefined : this.lastBySession.get(sessionId)
    return last?.configDir === configDir ? last : null
  }

  private lastWindow(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind
  ): RateLimitWindow | null {
    return this.lastReport(sessionId, configDir)?.[kind] ?? null
  }

  private setResetWindow(key: string, resetsAt: number, adopter?: string | null): void {
    this.resetByWindow.delete(key)
    this.resetByWindow.set(key, {
      resetsAt,
      adoptedBy: adopter ? new Set([adopter]) : new Set()
    })
    for (const oldest of this.resetByWindow.keys()) {
      if (this.resetByWindow.size <= MAX_TRACKED_CLAUDE_SESSIONS) {
        break
      }
      this.resetByWindow.delete(oldest)
    }
  }

  isUnchanged(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    apiDurationMs?: number
  ): boolean {
    const last = this.lastReport(sessionId, configDir)
    if (!last) {
      return false
    }
    if (
      apiDurationMs !== undefined &&
      last.apiDurationMs !== undefined &&
      apiDurationMs > last.apiDurationMs
    ) {
      return false
    }
    const previous = last[kind]
    return Boolean(previous && isSameClaudeUsageWindow(previous, incoming))
  }

  hasProgressedSince(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    sinceMs: number,
    activityAt: number,
    apiDurationMs?: number
  ): boolean {
    const last = this.lastReport(sessionId, configDir)
    const previous = last?.[kind] ?? null
    const observedAt = kind === 'session' ? last?.sessionObservedAt : last?.weeklyObservedAt
    if (!last || !previous || observedAt === null || observedAt === undefined) {
      return false
    }
    if (
      activityAt <= sinceMs ||
      previous.resetsAt === null ||
      incoming.resetsAt === null ||
      !isSameClaudeUsageReset(previous.resetsAt, incoming.resetsAt)
    ) {
      return false
    }
    const apiAdvanced =
      apiDurationMs !== undefined &&
      last.apiDurationMs !== undefined &&
      apiDurationMs > last.apiDurationMs
    return apiAdvanced || (observedAt > sinceMs && incoming.usedPercent > previous.usedPercent)
  }

  // Usage normally grows within a window, so a session's own drop is a redeemed/credited reset.
  // Other sessions dropping to it later are adopting that reset, not redeeming another.
  recordReset(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    now: number = Date.now()
  ): boolean {
    this.pruneExpiredResets(now)
    const previous = this.lastWindow(sessionId, configDir, kind)
    if (
      sessionId === null ||
      !previous ||
      previous.resetsAt === null ||
      incoming.resetsAt === null ||
      !isSameClaudeUsageReset(previous.resetsAt, incoming.resetsAt) ||
      incoming.usedPercent >= previous.usedPercent
    ) {
      return false
    }
    const key = resetWindowKey(configDir, kind)
    const recorded = this.resetByWindow.get(key)
    if (
      recorded &&
      isSameClaudeUsageReset(recorded.resetsAt, incoming.resetsAt) &&
      !recorded.adoptedBy.has(sessionId)
    ) {
      recorded.adoptedBy.add(sessionId)
      for (const oldest of recorded.adoptedBy) {
        if (recorded.adoptedBy.size <= MAX_TRACKED_CLAUDE_SESSIONS) {
          break
        }
        recorded.adoptedBy.delete(oldest)
      }
      return false
    }
    this.setResetWindow(key, incoming.resetsAt, sessionId)
    return true
  }

  markWindowDrop(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    now: number = Date.now()
  ): void {
    this.pruneExpiredResets(now)
    if (incoming.resetsAt === null || incoming.resetsAt <= now) {
      return
    }
    const key = resetWindowKey(configDir, kind)
    const recorded = this.resetByWindow.get(key)
    if (recorded && isSameClaudeUsageReset(recorded.resetsAt, incoming.resetsAt)) {
      if (sessionId) {
        recorded.adoptedBy.add(sessionId)
      }
      return
    }
    this.setResetWindow(key, incoming.resetsAt, sessionId)
  }

  /** Record server-observed same-window drops so pre-credit sessions catching up later adopt them once. */
  reconcileAuthoritative(
    configDir: string | null,
    authoritative: Partial<Record<ClaudeLiveUsageWindowKind, RateLimitWindow | null>>,
    previous?: Partial<Record<ClaudeLiveUsageWindowKind, RateLimitWindow | null>> | null,
    now: number = Date.now()
  ): void {
    this.pruneExpiredResets(now)
    for (const kind of ['session', 'weekly'] as const) {
      const settled = authoritative[kind] ?? null
      if (!settled || settled.resetsAt === null || settled.resetsAt <= now) {
        continue
      }
      const droppedFrom = (prior: RateLimitWindow | null | undefined): boolean =>
        Boolean(
          prior &&
          prior.resetsAt !== null &&
          isSameClaudeUsageReset(prior.resetsAt, settled.resetsAt) &&
          settled.usedPercent < prior.usedPercent
        )
      let sawDrop = droppedFrom(previous?.[kind])
      if (!sawDrop) {
        for (const report of this.lastBySession.values()) {
          if (report.configDir === configDir && droppedFrom(report[kind])) {
            sawDrop = true
            break
          }
        }
      }
      if (sawDrop) {
        this.markWindowDrop(null, configDir, kind, settled, now)
      }
    }
  }

  remember(
    sessionId: string | null,
    configDir: string | null,
    report: Pick<SessionReport, ClaudeLiveUsageWindowKind> & { apiDurationMs?: number },
    now: number = Date.now()
  ): void {
    if (sessionId === null) {
      return
    }
    this.pruneExpiredResets(now)
    const kept = this.lastReport(sessionId, configDir)
    const session = report.session ?? kept?.session ?? null
    const weekly = report.weekly ?? kept?.weekly ?? null
    const nextObservedAt = (
      incoming: RateLimitWindow | null,
      prior: RateLimitWindow | null | undefined,
      priorAt: number | null | undefined
    ): number | null => {
      if (!incoming) {
        return priorAt ?? null
      }
      return prior && isSameClaudeUsageWindow(prior, incoming) ? (priorAt ?? now) : now
    }
    this.lastBySession.delete(sessionId)
    this.lastBySession.set(sessionId, {
      configDir,
      // Partial posts omit a window without retracting the session's last report for it.
      session,
      weekly,
      sessionObservedAt: nextObservedAt(report.session, kept?.session, kept?.sessionObservedAt),
      weeklyObservedAt: nextObservedAt(report.weekly, kept?.weekly, kept?.weeklyObservedAt),
      ...(report.apiDurationMs !== undefined
        ? { apiDurationMs: report.apiDurationMs }
        : kept?.apiDurationMs !== undefined
          ? { apiDurationMs: kept.apiDurationMs }
          : {})
    })
    for (const oldest of this.lastBySession.keys()) {
      if (this.lastBySession.size <= MAX_TRACKED_CLAUDE_SESSIONS) {
        break
      }
      this.lastBySession.delete(oldest)
      for (const reset of this.resetByWindow.values()) {
        reset.adoptedBy.delete(oldest)
      }
    }
  }

  // After a reset, idle sessions still hold the pre-reset value for the same window.
  isResetWindow(
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind,
    incoming: RateLimitWindow,
    now: number
  ): boolean {
    const key = resetWindowKey(configDir, kind)
    const reset = this.resetByWindow.get(key)
    if (!reset) {
      return false
    }
    if (reset.resetsAt <= now) {
      this.resetByWindow.delete(key)
      return false
    }
    return isSameClaudeUsageReset(reset.resetsAt, incoming.resetsAt)
  }

  getTrackedCounts(): { sessions: number; resetWindows: number; maxResetAdopters: number } {
    let maxResetAdopters = 0
    for (const reset of this.resetByWindow.values()) {
      if (reset.adoptedBy.size > maxResetAdopters) {
        maxResetAdopters = reset.adoptedBy.size
      }
    }
    return {
      sessions: this.lastBySession.size,
      resetWindows: this.resetByWindow.size,
      maxResetAdopters
    }
  }
}
