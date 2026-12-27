import { cachedPRBranchOutcome } from '../../client/lookup/pr-read-identity'
import { candidateReadRequest, isBudgetedBackground } from './pr-refresh-candidate-policy'
import type { PRRefreshQueueEntry } from './pr-refresh-queue'

const BACKGROUND_BUDGET_WINDOW_MS = 5 * 60_000
const MIN_BACKGROUND_SPACING_MS = 10_000
// Rows, not requests: rows of one repository share requests, and the spacing bounds the rest.
const BACKGROUND_BUDGET_MAX = 60
const ACTIVE_BURST_WINDOW_MS = 30_000
const ACTIVE_BURST_MAX = 3
// The panel is empty until a first read answers, so these get their own, larger allowance.
const FIRST_READ_BURST_MAX = 12

export function usesActiveRefreshPacing(entry: PRRefreshQueueEntry): boolean {
  // Selected admission survives deselection while queued; periodic follow-ups clear the flag.
  return (
    entry.reason === 'active' ||
    (entry.reason === 'visible' && entry.priority >= 80 && entry.bypassBackgroundBudget === true)
  )
}

/** No answer yet, not even an error, so there is nothing to show while it waits. */
function isFirstRead(entry: PRRefreshQueueEntry): boolean {
  return (
    entry.candidate.cachedFetchedAt == null &&
    !cachedPRBranchOutcome(...candidateReadRequest(entry.candidate, entry.reason))
  )
}

export class PRRefreshPacing {
  private readonly backgroundStarts: number[] = []
  private readonly activeStartsByScope = new Map<string, number[]>()
  private lastBackgroundStartAt = 0

  clearActiveBurstWindow(windowId: number): void {
    const windowPrefix = `${windowId}::`
    for (const scope of Array.from(this.activeStartsByScope.keys())) {
      if (scope.startsWith(windowPrefix)) {
        this.activeStartsByScope.delete(scope)
      }
    }
  }

  noteBackgroundStart(): void {
    const now = Date.now()
    this.lastBackgroundStartAt = now
    this.backgroundStarts.push(now)
    this.pruneBackgroundStarts(now)
  }

  nextBudgetDelay(): number {
    const now = Date.now()
    this.pruneBackgroundStarts(now)
    const spacingDelay =
      this.lastBackgroundStartAt > 0
        ? Math.max(0, MIN_BACKGROUND_SPACING_MS - (now - this.lastBackgroundStartAt))
        : 0
    const windowDelay =
      this.backgroundStarts.length < BACKGROUND_BUDGET_MAX
        ? 0
        : Math.max(1_000, BACKGROUND_BUDGET_WINDOW_MS - (now - this.backgroundStarts[0]))
    return Math.max(spacingDelay, windowDelay)
  }

  /** How many more budgeted reads may start in this window. */
  remainingBudget(): number {
    this.pruneBackgroundStarts(Date.now())
    return BACKGROUND_BUDGET_MAX - this.backgroundStarts.length
  }

  activeOrder(a: PRRefreshQueueEntry, b: PRRefreshQueueEntry): number {
    if (!usesActiveRefreshPacing(a) || !usesActiveRefreshPacing(b)) {
      return 0
    }
    if (this.activeBurstScope(a) !== this.activeBurstScope(b)) {
      return 0
    }
    return b.queuedAt - a.queuedAt
  }

  entryDelay(entry: PRRefreshQueueEntry): number {
    const activeDelay = usesActiveRefreshPacing(entry) ? this.nextActiveBurstDelay(entry) : 0
    if (activeDelay > 0) {
      return activeDelay
    }
    return entry.bypassBackgroundBudget !== true && isBudgetedBackground(entry.reason)
      ? this.nextBudgetDelay()
      : 0
  }

  isActiveBurstDelayed(entry: PRRefreshQueueEntry): boolean {
    return usesActiveRefreshPacing(entry) && this.nextActiveBurstDelay(entry) > 0
  }

  noteActiveStart(entry: PRRefreshQueueEntry): void {
    const now = Date.now()
    const scope = this.activeAllowanceScope(entry, isFirstRead(entry))
    const activeStarts = this.pruneActiveStarts(scope, now)
    activeStarts.push(now)
    this.activeStartsByScope.set(scope, activeStarts)
  }

  private pruneBackgroundStarts(now: number): void {
    while (
      this.backgroundStarts.length > 0 &&
      now - this.backgroundStarts[0] > BACKGROUND_BUDGET_WINDOW_MS
    ) {
      this.backgroundStarts.shift()
    }
  }

  private activeBurstScope(entry: PRRefreshQueueEntry): string {
    const runtimeScope = entry.candidate.connectionId
      ? `ssh:${entry.candidate.connectionId}`
      : `local:${entry.candidate.localGitOptions?.wslDistro ?? 'host'}`
    return `${entry.windowId ?? 'global'}::${runtimeScope}`
  }

  private activeAllowanceScope(entry: PRRefreshQueueEntry, firstRead: boolean): string {
    return `${this.activeBurstScope(entry)}${firstRead ? '::first' : ''}`
  }

  private pruneActiveStarts(scope: string, now: number): number[] {
    const activeStarts = this.activeStartsByScope.get(scope) ?? []
    while (activeStarts.length > 0 && now - activeStarts[0] >= ACTIVE_BURST_WINDOW_MS) {
      activeStarts.shift()
    }
    if (activeStarts.length === 0) {
      this.activeStartsByScope.delete(scope)
    } else {
      this.activeStartsByScope.set(scope, activeStarts)
    }
    return activeStarts
  }

  private nextActiveBurstDelay(entry: PRRefreshQueueEntry): number {
    const now = Date.now()
    const firstRead = isFirstRead(entry)
    const activeStarts = this.pruneActiveStarts(this.activeAllowanceScope(entry, firstRead), now)
    if (activeStarts.length < (firstRead ? FIRST_READ_BURST_MAX : ACTIVE_BURST_MAX)) {
      return 0
    }
    return Math.max(1, ACTIVE_BURST_WINDOW_MS - (now - activeStarts[0]))
  }
}
