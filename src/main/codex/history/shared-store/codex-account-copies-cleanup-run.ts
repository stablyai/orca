import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { isCodexAccountHistoryWorkStopping } from './codex-account-history-index'
import { cleanUpCodexAccountCopies } from './codex-account-copies-cleanup'
import { canFindOpenFiles } from '../../../filesystem/open-file-check'
import {
  startCodexAccountCopiesWorker,
  stopCopiesWorker,
  type CodexAccountCopiesWorker
} from './codex-account-copies-worker'
import { reportCodexHistoryCopiesCleanup } from '../../../telemetry/codex-history-copies-telemetry'
import { forgetCodexHistoryDiskUsage } from '../disk-usage/codex-history-disk-usage'
import { notifyCodexHistorySizeChanged } from '../disk-usage/codex-history-size-events'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'

// Once per run, a while after the launch's passes settle, and only while no pass runs.
const DELAY_MS = 2 * 60_000
const RETRY_MS = 60_000
const MAX_RETRIES = 10
// A stopped move answers at once and its helper is killed; this bounds the rest of the run.
const STOP_WAIT_MS = 12_000
const inRootContext = AsyncLocalStorage.snapshot()

const warnFailed = (error: unknown): void =>
  console.warn('[codex-account-history] Old copies cleanup failed:', error)

/** The run's one cleanup of old account copies; a pass stops it before touching a home. */
export class CodexAccountCopiesCleanupRun {
  private scheduled = false
  private retries = 0
  private worker: CodexAccountCopiesWorker | null = null
  private running: Promise<void> | null = null
  private holding = false
  private stopRun: AbortController | null = null

  constructor(
    private readonly deps: {
      passRunning: () => boolean
      /** The homes the launch's census listed; read without touching the disk. */
      homes: () => string[]
      moveOutcome: (accountHome: string) => CodexHistoryMoveOutcome | null
      markerPath: () => string
    }
  ) {}

  schedule(delayMs = DELAY_MS): void {
    if (this.scheduled && delayMs === DELAY_MS) {
      return
    }
    this.scheduled = true
    const timer = inRootContext(() =>
      setTimeout(() => {
        const running = this.run().finally(() => {
          if (this.running === running) {
            this.running = null
          }
        })
        this.running = running
      }, delayMs)
    )
    timer.unref?.()
  }

  async stop(): Promise<void> {
    const worker = this.worker
    this.worker = null
    this.stopRun?.abort()
    this.stopRun = null
    // Only a move holds Codex's lock; the checks before it hold nothing, so a pass never waits.
    await stopCopiesWorker(worker, this.holding ? this.running : null, STOP_WAIT_MS)
  }

  private async run(): Promise<void> {
    if (isCodexAccountHistoryWorkStopping()) {
      return
    }
    if (this.deps.passRunning()) {
      // A pass that never settles must not keep a timer firing all run: a later launch retries.
      this.retries += 1
      if (this.retries <= MAX_RETRIES) {
        this.schedule(RETRY_MS)
      }
      return
    }
    const homes = this.deps.homes().filter((home) => this.deps.moveOutcome(home) === 'moved')
    // Where open files can't be told, no worker starts.
    if (homes.length === 0 || !canFindOpenFiles()) {
      return
    }
    let worker: CodexAccountCopiesWorker
    try {
      worker = startCodexAccountCopiesWorker()
    } catch (error) {
      // The scheduled run is never awaited, so nothing else would handle this.
      warnFailed(error)
      return
    }
    this.worker = worker
    const stopRun = new AbortController()
    this.stopRun = stopRun
    let deletedAny = false
    try {
      const tally = await cleanUpCodexAccountCopies({
        homes,
        storeHome: getSystemCodexHomePath(),
        moveOutcome: (home) => (this.worker === worker ? this.deps.moveOutcome(home) : null),
        shouldStop: () => this.worker !== worker || isCodexAccountHistoryWorkStopping(),
        stopSignal: stopRun.signal,
        worker,
        managedAccountsRoot: join(getAppEnvironment().getPath('userData'), 'codex-accounts'),
        onHold: (holding) => {
          this.holding = holding
        },
        onDeleted: () => {
          deletedAny = true
        }
      })
      if (tally) {
        console.info(
          `[codex-account-history] Old copies cleanup: ${tally.deleted} deleted, longest lock hold ${tally.maxHoldMs} ms`
        )
        await reportCodexHistoryCopiesCleanup(this.deps.markerPath(), tally)
      }
    } catch (error) {
      warnFailed(error)
    } finally {
      const ended = worker.stop().catch(() => {})
      // Also when stopped midway, once the worker's last delete is done; a launch never waits for it.
      if (deletedAny) {
        void ended.then(() => {
          forgetCodexHistoryDiskUsage()
          notifyCodexHistorySizeChanged()
        })
      }
      if (this.worker === worker) {
        this.worker = null
        await ended
      }
    }
  }
}
