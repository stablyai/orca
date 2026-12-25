import { getPtyIdForPaneKey, registerPaneKeyTeardownListener } from '../../../pty/pane/key-state'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameClaudeUsageReset } from './claude-usage-window'

export type ClaudeLiveUsageWindowKind = 'session' | 'weekly'

type ResetWindow = { resetsAt: number; adoptedBy: Set<string> }

type SessionReport = {
  configDir: string | null
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
}

function resetWindowKey(configDir: string | null, kind: ClaudeLiveUsageWindowKind): string {
  return JSON.stringify([configDir, kind])
}

const MAX_RESET_WINDOWS = 64

// A session learns quota only from its own API responses, so its reports are ordered while sessions' are not.
export class ClaudeLiveUsageSessionReports {
  private readonly lastBySession = new Map<string, SessionReport>()
  private readonly byPane = new Map<string, string>()
  private readonly unbound = new Map<string, number>()
  private unsubscribe?: () => void

  private dropPane = (pane: string): void => {
    const id = this.byPane.get(pane)
    if (id) {
      this.byPane.delete(pane)
      this.lastBySession.delete(id)
      for (const reset of this.resetByWindow.values()) {
        reset.adoptedBy.delete(id)
      }
    }
  }

  clear(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.byPane.clear()
    this.unbound.clear()
    this.lastBySession.clear()
    this.resetByWindow.clear()
  }

  // Keyed by account and window kind; each account keeps its reset until that window ends.
  private readonly resetByWindow = new Map<string, ResetWindow>()

  private pruneExpiredResets(now: number): void {
    for (const [key, reset] of this.resetByWindow) {
      if (reset.resetsAt <= now) {
        this.resetByWindow.delete(key)
      }
    }
  }

  lastWindow(
    sessionId: string | null,
    configDir: string | null,
    kind: ClaudeLiveUsageWindowKind
  ): RateLimitWindow | null {
    const last = sessionId === null ? undefined : this.lastBySession.get(sessionId)
    return last?.configDir === configDir ? last[kind] : null
  }

  // Usage only grows within a window, so a session's own drop is a redeemed reset.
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
      return false
    }
    this.resetByWindow.delete(key)
    this.resetByWindow.set(key, { resetsAt: incoming.resetsAt, adoptedBy: new Set([sessionId]) })
    for (const oldest of this.resetByWindow.keys()) {
      if (this.resetByWindow.size <= MAX_RESET_WINDOWS) {
        break
      }
      this.resetByWindow.delete(oldest)
    }
    return true
  }

  remember(
    sessionId: string,
    configDir: string | null,
    report: Pick<SessionReport, ClaudeLiveUsageWindowKind>,
    now: number = Date.now(),
    paneKey?: string | null
  ): void {
    this.pruneExpiredResets(now)
    this.unbound.delete(sessionId)
    if (paneKey && getPtyIdForPaneKey(paneKey)) {
      this.unsubscribe ??= registerPaneKeyTeardownListener(this.dropPane)
      if (this.byPane.get(paneKey) !== sessionId) {
        this.dropPane(paneKey)
        this.byPane.set(paneKey, sessionId)
      }
    } else {
      this.unbound.set(sessionId, now)
    }
    const last = this.lastBySession.get(sessionId)
    const kept = last?.configDir === configDir ? last : null
    this.lastBySession.set(sessionId, {
      configDir,
      // Partial posts omit a window without retracting the session's last report for it.
      session: report.session ?? kept?.session ?? null,
      weekly: report.weekly ?? kept?.weekly ?? null
    })
    for (const [oldest, at] of this.unbound) {
      if (now - at < 30 * 60_000) {
        break
      }
      this.unbound.delete(oldest)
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
}
