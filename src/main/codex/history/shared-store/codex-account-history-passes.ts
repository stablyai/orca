import {
  isSettledHistoryPassCurrent,
  historyStoreIdentity,
  assertHistoryLaunchReady,
  historyStoreGuard,
  HISTORY_PASS_MOVE_OUTCOMES,
  resolveHistoryPassTarget,
  type HistoryPassOptions,
  type HistoryPassTarget
} from './codex-history-store-state'
import type * as HistoryLinks from './codex-account-history-links'
import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, join } from 'node:path'
import { withSpan } from '../../../observability/tracer'
import { normalizeRuntimePathForComparison as normalizeHome } from '../../../../shared/file-access/cross-platform-path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  hasIncompleteHostCodexIndexHeal,
  isCodexAccountHistoryWorkStopping,
  requestHostCodexIndexHeal,
  CodexHistoryPassProgress
} from './codex-account-history-index'
import type {
  CodexHistoryImportRunner,
  CodexHistoryImportSettings
} from '../import/codex-history-import-runner'

import { CodexHistoryPassRequests } from './codex-history-pass-queue'
import { WRITER_LOCKS } from './codex-thread-writer-locks'
import { CodexHistoryMoveReport } from '../../../telemetry/codex-history-move-telemetry'
import { isLinkedDirectory } from '../../../filesystem/merged-directory-link'
import { CodexAccountCopiesCleanupRun } from './codex-account-copies-cleanup-run'

const BUSY_RETRY_MS = 5 * 60_000
// Retries start outside any pass's trace, so each is its own trace instead of nesting forever.
const inRootContext = AsyncLocalStorage.snapshot()

/**
 * Host account history passes, one at a time (homes merging into one store at once would race on
 * its folders), a launch's own ahead of background ones; the newest request for a home replaces
 * an older one still queued. A home settled in a mode this run skips later passes.
 */
export class CodexAccountHistoryPasses {
  constructor(
    private readonly homes: {
      /** The host homes that should be shared now; null while sharing is off. */
      sharedHomes: () => string[] | null
      wslHomeCount: () => number
    }
  ) {}

  private censusWaiting = false
  // The newest shared listing a census ran, as given; the copies cleanup reads it, never relisting.
  private listedSharedHomes: string[] = []
  // The newest listing, which the waiting move census reports on; empty once sharing went off.
  private censusHomes: string[] = []
  private readonly moveReport = new CodexHistoryMoveReport({
    wslHomeCount: () => this.homes.wslHomeCount(),
    // A launch's own pass runs before its census refreshes the listing.
    currentHomes: () => {
      const homes = this.homes.sharedHomes()
      this.censusHomes = (homes ?? []).map((home) => normalizeHome(home))
      return homes && this.censusHomes
    },
    markerPath: () => join(getOrcaUserDataPath(), 'codex-account-history', 'move-status-sent.json')
  })

  /**
   * Whether a busy home should still be shared, asked when its retry's pass starts: the setting
   * and the account may both have changed since it was found busy, or while the retry was queued.
   */
  private isStillShared(accountHome: string): boolean {
    const key = normalizeHome(accountHome)
    return this.homes.sharedHomes()?.some((home) => normalizeHome(home) === key) ?? false
  }

  private readonly requests = new CodexHistoryPassRequests()
  private readonly settledThisRun = new Map<string, string | false>()
  // When a home's lock folder last failed to link (another volume, a user's own link, a full
  // disk): a pass starts the helper again only after the busy retry's interval.
  private readonly lockFolderFailedAt = new Map<string, number>()
  private readonly busyRetries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly passProgress = new CodexHistoryPassProgress()
  // Loaded on first importHistory call so profiles without an import folder skip the runner graph.
  private importsPromise: Promise<CodexHistoryImportRunner> | null = null

  private loadImports(): Promise<CodexHistoryImportRunner> {
    if (!this.importsPromise) {
      const pending = import('../import/codex-history-import-runner')
        .then(
          ({ CodexHistoryImportRunner }) =>
            new CodexHistoryImportRunner({
              // Only publishing pauses the index heal: a frozen import folder must not hold it.
              publish: (job) => this.requests.enqueue('host', () => this.passProgress.run(job)),
              waitForLaunches: () => this.requests.whenNoLaunchWaiting('host'),
              requestIndexHeal: (storeHome, indexPendingDir) =>
                requestHostCodexIndexHeal(indexPendingDir, storeHome, this.passProgress)
            })
        )
        .catch((error) => {
          if (this.importsPromise === pending) {
            this.importsPromise = null
          }
          throw error
        })
      this.importsPromise = pending
    }
    return this.importsPromise
  }
  private readonly copiesCleanup = new CodexAccountCopiesCleanupRun({
    passRunning: this.passProgress.isPaused,
    homes: () => this.listedSharedHomes,
    moveOutcome: (home, storeHome) =>
      this.settledThisRun.get(normalizeHome(home)) === historyStoreIdentity(storeHome) &&
      !this.requests.has(normalizeHome(home))
        ? 'moved'
        : null,
    markerPath: () =>
      join(getOrcaUserDataPath(), 'codex-account-history', 'copies-cleanup-sent.json')
  })
  captureLaunchReadiness(accountHome: string, shared: boolean): () => Promise<boolean> {
    const key = normalizeHome(accountHome)
    const approved = this.settledThisRun.get(key)
    const settled = () => this.settledThisRun.get(key)
    return async () => {
      const home = getSystemCodexHomePath()
      const ready = await isSettledHistoryPassCurrent(accountHome, home, shared, settled)
      return ready && settled() === approved && !this.requests.has(key)
    }
  }
  isPreparedForLaunch(accountHome: string, shared: boolean): Promise<boolean> {
    return this.captureLaunchReadiness(accountHome, shared)()
  }

  /** `forLaunch`: a launch waits on it, so it goes ahead of queued background passes. */
  run(accountHome: string, shared: boolean, options: HistoryPassOptions = {}): Promise<void> {
    const key = normalizeHome(accountHome)
    if (shared && this.busyRetries.has(key) && !this.requests.has(key)) {
      // Found busy and nothing queued for it: its retry looks again within five minutes. A launch
      // doesn't pay for a probe (a PowerShell start on Windows) meanwhile.
      return options.forLaunch
        ? assertHistoryLaunchReady(this.isPreparedForLaunch(accountHome, shared))
        : Promise.resolve()
    }
    // A launch's own pass goes ahead of background ones, never behind a queued one.
    return this.requests
      .request(
        { queue: 'host', home: key, shared, forLaunch: options.forLaunch ?? false },
        async (forLaunch, beforePass) => {
          if (options.stillWanted && !options.stillWanted()) {
            return
          }
          const failedAt = this.lockFolderFailedAt.get(key)
          if (shared && failedAt !== undefined && Date.now() - failedAt < BUSY_RETRY_MS) {
            return
          }
          const target = await resolveHistoryPassTarget(
            accountHome,
            getSystemCodexHomePath(),
            shared
          )
          const { storeHome, indexPendingDir } = target
          const settled = shared ? historyStoreIdentity(storeHome) : false
          if (this.settledThisRun.get(key) === settled) {
            // Moves are done; only index work a stopped or failed heal left behind is retried.
            if (indexPendingDir && hasIncompleteHostCodexIndexHeal(indexPendingDir)) {
              requestHostCodexIndexHeal(indexPendingDir, storeHome, this.passProgress)
            }
            return
          }
          await this.passProgress.run(async () => {
            try {
              await this.runPass(key, target, { forLaunch, beforePass })
            } finally {
              // A refused pass can also have paused an in-flight heal.
              if (indexPendingDir) {
                requestHostCodexIndexHeal(indexPendingDir, storeHome, this.passProgress)
              }
            }
          })
        },
        options.beforePass
      )
      .then(() =>
        options.forLaunch
          ? assertHistoryLaunchReady(this.isPreparedForLaunch(accountHome, shared))
          : undefined
      )
  }

  /** Every home's pass in the background; once all settle, the move report from this listing. */
  runAll(accountHomes: string[], shared: boolean): void {
    // An unshare since leaves nothing to report.
    this.censusHomes = shared ? accountHomes.map((home) => normalizeHome(home)) : []
    this.listedSharedHomes = shared ? accountHomes : []
    // One census waits at a time and reports the newest shared listing: a pass that never
    // settles must not gather one per launch.
    if (!shared || this.censusWaiting) {
      for (const home of accountHomes) {
        void this.run(home, shared)
      }
      return
    }
    this.censusWaiting = true
    void Promise.all(accountHomes.map((home) => this.run(home, shared).catch(() => {})))
      .then(() => this.reportUnlessPending(null))
      .then(() => this.copiesCleanup.schedule())
      .finally(() => {
        this.censusWaiting = false
      })
  }

  /** Reports the move status if every listed home has settled; for launches no census follows. */
  reportMoves(): void {
    void this.reportUnlessPending(null)
  }

  /** Copies the import folder's conversations that ~/.codex lacks into it (see the runner). */
  async importHistory(
    getSettings: () => CodexHistoryImportSettings,
    options: { settingChanged?: boolean } = {}
  ): Promise<void> {
    // Let settings changes clear staging caches even if the source was just removed.
    const coldStart = !this.importsPromise && !options.settingChanged
    if (coldStart && !getSettings().codexSessionSourceHome?.host) {
      return
    }
    const imports = await this.loadImports()
    return imports.importHistory(getSettings, options)
  }

  private async runPass(
    key: string,
    target: HistoryPassTarget,
    options: HistoryPassOptions
  ): Promise<void> {
    const { accountHome, shared } = target
    // A pass may move files in that home's folders: no copy is deleted beside it.
    await this.copiesCleanup.stop()
    const links = options.beforePass ? await import('./codex-account-history-links') : undefined
    await options.beforePass?.()
    this.settledThisRun.delete(key)
    // Recorded in the trace log, so a home that never moves shows why.
    const outcome = await withSpan('codex-account-history.pass', async (span) => {
      span.setAttribute('account', basename(dirname(accountHome)))
      const result = await this.passOutcome(key, target, links)
      span.setAttribute('outcome', result)
      return result
    })
    const moveOutcome = shared ? HISTORY_PASS_MOVE_OUTCOMES[outcome] : undefined
    if (moveOutcome) {
      this.moveReport.record(key, moveOutcome)
      // A retry, or a home a later launch added, can complete the listing; a launch's own pass
      // leaves it to the census that follows.
      if (!options.forLaunch) {
        void this.reportUnlessPending(key)
      }
    } else {
      this.moveReport.forget(key)
    }
    if (options.forLaunch && !shared && outcome !== 'unshared') {
      throw new Error('Codex history detachment must finish before launching with private history.')
    }
  }

  // While another listed home's pass is queued or running, the rest may hold a previous launch's
  // outcomes; that pass reports when it finishes.
  private reportUnlessPending(finishedKey: string | null): Promise<void> {
    const pending = this.censusHomes.some((home) => home !== finishedKey && this.requests.has(home))
    return pending ? Promise.resolve() : this.moveReport.report(this.censusHomes)
  }

  private async passOutcome(
    key: string,
    { accountHome, storeHome, indexPendingDir, shared }: HistoryPassTarget,
    links?: typeof HistoryLinks
  ): Promise<string> {
    const onWarning = (error: unknown): void => {
      console.warn('[codex-account-history] Account history was not fully shared:', error)
    }
    // Whatever this pass settles, an older busy retry no longer speaks for the home.
    this.cancelRetry(key)
    try {
      const { shareCodexAccountHistory, unshareCodexAccountHistory } =
        links ?? (await import('./codex-account-history-links'))
      if (!shared) {
        this.lockFolderFailedAt.delete(key)
        if (await unshareCodexAccountHistory({ accountHome, storeHome, onWarning })) {
          this.settledThisRun.set(key, false)
          return 'unshared'
        }
        return 'incomplete'
      }
      if (!indexPendingDir) {
        return 'failed'
      }
      const guard = historyStoreGuard(storeHome)
      const result = await shareCodexAccountHistory({
        accountHome,
        storeHome,
        assertStoreCurrent: guard.assertCurrent,
        // A user's own CODEX_SQLITE_HOME already points every home's databases at the store.
        sqliteHome: process.env.CODEX_SQLITE_HOME?.trim() ? null : storeHome,
        indexPendingDir,
        platform: process.platform,
        onWarning
      })
      if (guard.rejected()) {
        return 'failed'
      }
      if (result === 'shared') {
        this.settledThisRun.set(key, historyStoreIdentity(storeHome))
      }
      if (result === 'busy' || result === 'no-helper') {
        this.retryWhenIdle(key, accountHome)
      }
      // Only a lock folder that couldn't link starts the helper again each pass; a history folder
      // that failed (an antivirus handle, say) is cheap to retry.
      if (
        result === 'private' &&
        !(await isLinkedDirectory(join(accountHome, WRITER_LOCKS), join(storeHome, WRITER_LOCKS)))
      ) {
        this.lockFolderFailedAt.set(key, Date.now())
      }
      return result
    } catch (error) {
      onWarning(error)
      return 'failed'
    }
  }

  private cancelRetry(key: string): void {
    clearTimeout(this.busyRetries.get(key))
    this.busyRetries.delete(key)
  }

  // The account in use always has a Codex running at launch: retry until a moment none holds a lock.
  private retryWhenIdle(key: string, accountHome: string): void {
    if (this.busyRetries.has(key)) {
      return
    }
    const timer = inRootContext(() =>
      setTimeout(() => {
        this.busyRetries.delete(key)
        // A request queued since (an unshare above all) decides instead; the retry would replace it.
        const stillWanted = () =>
          !isCodexAccountHistoryWorkStopping() && this.isStillShared(accountHome)
        if (stillWanted() && !this.requests.has(key)) {
          void this.run(accountHome, true, { stillWanted }).catch(() => {})
        }
      }, BUSY_RETRY_MS)
    )
    timer.unref?.()
    this.busyRetries.set(key, timer)
  }
}
