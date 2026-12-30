import { captureAgyTaskSelection } from '../../antigravity/profiles/antigravity-profile-session'
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../../antigravity/accounts/agy-account-selection'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import {
  executeWarmSidecarTurn,
  resolveWarmSidecarPoolOptions,
  type AcpWarmSidecarPoolOptions,
  type WarmSidecarRunInput
} from './acp-warm-sidecar-turn'
import {
  closeRetainedWarmSidecars,
  disposeWarmSidecarWorker,
  isHealthyWarmSidecar,
  openWarmSidecarWorker,
  pickOldestIdleWarmSidecar,
  pruneExitedWarmSidecars,
  type WarmSidecarPoolDeps,
  type WarmSidecarWorker
} from './acp-warm-sidecar-worker'

type BreakerState = { failures: number; openUntil: number }

/** Keeps up to `maxWorkers` warm, isolated, tool-free ACP processes for fast prompt suggestions. */
export class AcpWarmSidecarPool {
  private readonly workers = new Map<string, WarmSidecarWorker>()
  private readonly opening = new Map<string, Promise<WarmSidecarWorker | null>>()
  private readonly breakers = new Map<string, BreakerState>()
  private readonly retainedFailed = new Map<AcpStructuredConnection, () => Promise<void>>()
  private readonly inFlightRuns = new Set<Promise<string | null>>()
  private readonly pendingTurns = new Set<Promise<unknown>>()
  private readonly closingWorkers = new Map<WarmSidecarWorker, Promise<boolean>>()
  private readonly pendingCleanups = new Set<Promise<void>>()
  private readonly shutdown = new AbortController()
  private readonly options: Required<AcpWarmSidecarPoolOptions>

  constructor(
    private readonly deps: WarmSidecarPoolDeps,
    options: AcpWarmSidecarPoolOptions = {}
  ) {
    this.options = resolveWarmSidecarPoolOptions(options)
    if (deps.spec.agent === 'antigravity' && privateAntigravityAccountsEnabled()) {
      const unsubscribe = AGY_HOST_SELECTION.onChanged(() => {
        this.breakers.clear()
        for (const worker of this.workers.values()) {
          if (!worker.inFlight) {
            void this.disposeWorker(worker)
          }
        }
      })
      this.shutdown.signal.addEventListener('abort', unsubscribe, { once: true })
    }
  }

  run(input: WarmSidecarRunInput): Promise<string | null> {
    const task = this.runTracked(input)
    this.inFlightRuns.add(task)
    return task.finally(() => {
      this.inFlightRuns.delete(task)
    })
  }

  async closeAll(): Promise<boolean> {
    this.shutdown.abort()
    await Promise.allSettled([...this.opening.values(), ...this.inFlightRuns, ...this.pendingTurns])
    const list = [...this.workers.values()]
    this.workers.clear()
    const workerResults = await Promise.all(list.map((worker) => this.disposeWorker(worker)))
    const closingResults = await Promise.all(this.closingWorkers.values())
    const retainedClosed = await closeRetainedWarmSidecars(this.retainedFailed)
    await Promise.all(this.pendingCleanups)
    return workerResults.every(Boolean) && closingResults.every(Boolean) && retainedClosed
  }

  private async runTracked(input: WarmSidecarRunInput): Promise<string | null> {
    if (
      this.shutdown.signal.aborted ||
      input.signal?.aborted ||
      input.shouldExecute?.() === false
    ) {
      return null
    }
    const selection = captureAgyTaskSelection(this.deps.spec.agent)
    const key = JSON.stringify(
      selection ? [input.accountHome, selection.revision] : input.accountHome
    )
    const breaker = this.breakers.get(key)
    if (breaker && breaker.openUntil > this.options.now()) {
      return null
    }
    const signal = input.signal
      ? AbortSignal.any([this.shutdown.signal, input.signal])
      : this.shutdown.signal

    let worker: WarmSidecarWorker | null = null
    try {
      worker = await this.acquireWorker(key, input.accountHome, signal, input.shouldExecute)
      if (!worker) {
        return null
      }
      const active = worker
      try {
        if (this.shutdown.signal.aborted) {
          return null
        }
        const queued = this.enqueueOnWorker(active, async () => {
          if (
            selection?.stale() ||
            active.disposed ||
            this.shutdown.signal.aborted ||
            signal.aborted ||
            input.shouldExecute?.() === false
          ) {
            return null
          }
          this.clearIdleTimer(active)
          try {
            return await executeWarmSidecarTurn({
              connection: active.connection,
              cwd: active.cwd,
              authMethodId: active.authMethodId,
              spec: this.deps.spec,
              logger: this.deps.logger,
              prompt: input.prompt,
              model: input.model,
              requestTimeoutMs: this.options.requestTimeoutMs,
              signal,
              shouldExecute: input.shouldExecute,
              onTainted: () => {
                active.tainted = true
              }
            })
          } finally {
            if (active.tainted) {
              await this.disposeWorker(active)
            } else if (isHealthyWarmSidecar(active)) {
              this.touchIdleTimer(active)
            }
          }
        })
        const result = await waitForPromiseWithSignal(queued, signal)
        if (result !== null && !active.tainted && !active.disposed) {
          this.breakers.delete(key)
        }
        return selection?.stale() ? null : result
      } finally {
        active.inFlight = Math.max(0, active.inFlight - 1)
        if (!active.inFlight && selection?.stale()) {
          await this.disposeWorker(active)
        }
      }
    } catch {
      if (signal.aborted || input.shouldExecute?.() === false) {
        if (worker?.tainted) {
          await this.disposeWorker(worker)
        }
        return null
      }
      if (worker) {
        this.recordFailure(key)
        await this.disposeWorker(worker)
      }
      this.deps.logger?.warn('Warm ACP prompt suggestion failed', {
        scope: 'acp-warm-sidecar',
        agent: this.deps.spec.agent
      })
      return null
    }
  }

  private recordFailure(key: string): void {
    const failures = (this.breakers.get(key)?.failures ?? 0) + 1
    const openUntil =
      failures >= this.options.breakerThreshold
        ? this.options.now() + this.options.breakerCooldownMs
        : 0
    this.breakers.set(key, { failures, openUntil })
  }

  private reserveIfHealthy(worker: WarmSidecarWorker | null | undefined): WarmSidecarWorker | null {
    const target = worker ?? undefined
    if (!isHealthyWarmSidecar(target)) {
      return null
    }
    target.inFlight += 1
    this.touchIdleTimer(target)
    return target
  }

  private async acquireWorker(
    key: string,
    accountHome: AgentSessionAccountHome,
    signal: AbortSignal,
    shouldExecute?: () => boolean
  ): Promise<WarmSidecarWorker | null> {
    const existing = this.workers.get(key)
    const reused = this.reserveIfHealthy(existing)
    if (reused) {
      return reused
    }
    const inFlightOpen = this.opening.get(key)
    if (inFlightOpen) {
      return this.reserveIfHealthy(await waitForPromiseWithSignal(inFlightOpen, signal))
    }
    const staleDisposal = existing ? this.disposeWorker(existing) : null
    const slot = Promise.withResolvers<WarmSidecarWorker | null>()
    const openPromise = slot.promise
    void openPromise.catch(() => undefined)
    this.opening.set(key, openPromise)
    void (async () => {
      try {
        if (staleDisposal) {
          await staleDisposal
        }
        while (this.activeProcessCount() > this.options.maxWorkers) {
          const oldestIdle = pickOldestIdleWarmSidecar(this.workers.values())
          if (!oldestIdle) {
            if (this.opening.get(key) === openPromise) {
              this.opening.delete(key)
            }
            slot.resolve(null)
            return
          }
          await this.disposeWorker(oldestIdle)
        }
        if (this.shutdown.signal.aborted) {
          slot.resolve(null)
          return
        }
        const worker = await openWarmSidecarWorker({
          key,
          accountHome,
          deps: this.deps,
          requestTimeoutMs: this.options.requestTimeoutMs,
          now: this.options.now,
          signal: this.shutdown.signal,
          onExit: (exited) => {
            void this.disposeWorker(exited)
          },
          onUnprovenClose: (conn, cleanup) => {
            this.retainedFailed.set(conn, cleanup)
          }
        })
        if (!worker) {
          slot.resolve(null)
          return
        }
        if (this.shutdown.signal.aborted) {
          await this.disposeWorker(worker)
          slot.resolve(null)
          return
        }
        if (this.opening.get(key) === openPromise) {
          this.opening.delete(key)
        }
        this.workers.set(key, worker)
        this.touchIdleTimer(worker)
        slot.resolve(worker)
      } catch (error) {
        if (!this.shutdown.signal.aborted) {
          this.recordFailure(key)
        }
        slot.reject(error)
      } finally {
        if (this.opening.get(key) === openPromise) {
          this.opening.delete(key)
        }
      }
    })()
    const worker = await waitForPromiseWithSignal(openPromise, signal)
    return signal.aborted || shouldExecute?.() === false ? null : this.reserveIfHealthy(worker)
  }

  private enqueueOnWorker<T>(worker: WarmSidecarWorker, task: () => Promise<T>): Promise<T> {
    const next = worker.chain.then(task, task)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    worker.chain = settled
    this.pendingTurns.add(settled)
    void settled.finally(() => this.pendingTurns.delete(settled))
    return next
  }

  private activeProcessCount(): number {
    pruneExitedWarmSidecars(this.retainedFailed, this.pendingCleanups)
    return (
      this.workers.size + this.opening.size + this.closingWorkers.size + this.retainedFailed.size
    )
  }

  private clearIdleTimer(worker: WarmSidecarWorker): void {
    if (worker.idleTimer) {
      clearTimeout(worker.idleTimer)
      worker.idleTimer = null
    }
  }

  private touchIdleTimer(worker: WarmSidecarWorker): void {
    this.clearIdleTimer(worker)
    worker.lastUsedAt = this.options.now()
    const timer = setTimeout(() => {
      if (worker.inFlight === 0) {
        void this.disposeWorker(worker)
      }
    }, this.options.idleTimeoutMs)
    timer.unref?.()
    worker.idleTimer = timer
  }

  private disposeWorker(worker: WarmSidecarWorker): Promise<boolean> {
    const existing = this.closingWorkers.get(worker)
    if (existing) {
      return existing
    }
    if (this.workers.get(worker.key) === worker) {
      this.workers.delete(worker.key)
    }
    const task = disposeWarmSidecarWorker(worker, this.workers, this.retainedFailed, (w) =>
      this.clearIdleTimer(w)
    )
    this.closingWorkers.set(worker, task)
    return task.finally(() => {
      if (this.closingWorkers.get(worker) === task) {
        this.closingWorkers.delete(worker)
      }
    })
  }
}
