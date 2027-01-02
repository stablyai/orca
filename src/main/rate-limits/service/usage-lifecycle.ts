import type { BrowserWindow } from 'electron'
import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { FetchCycles } from './fetch-cycles'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexResetScheduler } from './inactive-codex-reset-poll'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { MuseUsageAccount } from './service-muse-usage-fetch'
import { MIN_REFETCH_MS } from './service-types'
import type { SharedFetchQueue } from './shared-fetch-queue'
import type { CursorSignInRefresh } from './sibling-providers/cursor-sign-in-refresh'
import type { UsagePolling } from './usage-polling'
import type { UsageReadingHistory } from './usage-reading-history'
import type { UsageStatePublisher } from './usage-state-publisher'
import type { UsageWindow } from './usage-window'

/** Starts and stops reading usage, and follows the desktop window coming into view. */
export class UsageLifecycle {
  stopped = false
  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY
  private unsubscribeMuseAccounts: (() => void) | null = null
  private unsubscribePowerLifecycle: (() => void) | null = null

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      history: UsageReadingHistory
      publisher: UsageStatePublisher
      window: UsageWindow
      claude: ClaudeUsageAccount
      muse: MuseUsageAccount
      syncMuseAccountSelection: (
        activeAccountId: string | null,
        options?: { skipFetch?: boolean }
      ) => void
      cycles: FetchCycles
      queue: SharedFetchQueue
      polling: UsagePolling
      antigravity: AntigravityUsage
      inactiveClaude: InactiveClaudeUsage
      inactiveCodex: InactiveCodexUsage
      inactiveCodexReset: InactiveCodexResetScheduler
      cursorSignIn: CursorSignInRefresh
    }
  ) {}

  start(options: { fetchImmediately?: boolean } = {}): void {
    const { gate, readings, claude, muse, syncMuseAccountSelection, polling, queue, window } =
      this.deps
    this.stopped = false
    this.unsubscribeMuseAccounts?.()
    this.unsubscribeMuseAccounts = null
    if (hasAppEnvironment()) {
      const managedAccounts = getManagedDataAccountService()
      let currentActiveId: string | null | undefined
      try {
        currentActiveId = managedAccounts.list('muse').activeAccountId
      } catch {
        currentActiveId = undefined
      }
      if (muse.lastActiveAccountId === undefined) {
        muse.lastActiveAccountId = currentActiveId
      } else if (currentActiveId !== undefined) {
        syncMuseAccountSelection(currentActiveId, {
          skipFetch: options.fetchImmediately === false
        })
      }
      this.unsubscribeMuseAccounts = managedAccounts.onChanged((provider, state) => {
        if (provider === 'muse') {
          syncMuseAccountSelection(state.activeAccountId)
        }
      })
    }
    readings.watchMuseExpiry()
    polling.start()
    this.deps.inactiveCodexReset.start()
    this.unsubscribePowerLifecycle?.()
    this.unsubscribePowerLifecycle = subscribeSystemPowerLifecycle({
      onSuspend: () => this.deps.inactiveCodexReset.sync(),
      onResume: () => this.deps.inactiveCodexReset.sync()
    })
    if (options.fetchImmediately !== false) {
      polling.clearDeferredStartup()
      void polling.fetchAll()
    } else {
      if (window.current || gate.viewers > 0) {
        polling.scheduleDeferredStartup()
      }
      // Passive terminal usage needs account attribution even without a usage viewer.
      if (gate.isEnabled('claude') && !claude.isOAuthEnabled()) {
        void queue.fetchClaude({ force: true })
      }
    }
    polling.sync()
    void this.deps.inactiveClaude.hydrateFromReadings().catch(() => {})
  }

  stop(): void {
    const { publisher, cycles, antigravity, queue, inactiveClaude, inactiveCodex } = this.deps
    this.stopped = true
    this.unsubscribeMuseAccounts?.()
    this.unsubscribeMuseAccounts = null
    this.unsubscribePowerLifecycle?.()
    this.unsubscribePowerLifecycle = null
    this.deps.inactiveCodexReset.stop()
    this.deps.cursorSignIn.forget()
    publisher.deltas.clear()
    cycles.abortAll()
    antigravity.stop()
    queue.clear()
    inactiveClaude.dropQueued()
    inactiveClaude.fetching.clear()
    inactiveCodex.fetching.clear()
    queue.releaseWaiters()
    antigravity.lane.releaseWaiters()
    this.deps.polling.stop()
    this.deps.readings.stopMuseExpiry()
    this.deps.window.detach()
    this.deps.history.store?.stop()
  }

  attach(mainWindow: BrowserWindow, publishToWindows?: (state: RateLimitState) => void): void {
    const { polling, publisher, window } = this.deps
    window.attach(mainWindow, publishToWindows, {
      onResume: (allowVisibleBootstrap) => {
        publisher.flushDesktop()
        polling.sync()
        void polling.refreshIfWatched({ allowVisibleBootstrap })
      },
      onPause: () => polling.sync(),
      onClosed: () => {
        publisher.deltas.clearDesktop()
        polling.sync()
      }
    })
    polling.sync()
    polling.scheduleDeferredStartup()
  }

  refreshOnOwnerReturn(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastOwnerReturnAt
    // Admit and restamp after a backward clock change.
    if (elapsed >= 0 && elapsed < MIN_REFETCH_MS) {
      return Promise.resolve()
    }
    this.lastOwnerReturnAt = now
    return this.deps.polling.refreshIfWatched()
  }
}
