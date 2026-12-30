import {
  PLUGIN_WORKER_IDLE_REAP_MS,
  PLUGIN_WORKER_MAX_ACTIVE_DEFAULT
} from '../../../shared/plugins/workers/plugin-host-protocol'
import {
  PluginSupervisor,
  type PluginRestartDecision,
  type PluginRunState
} from './worker-supervision/plugin-supervisor'
import type {
  PluginWorkerHandle,
  PluginWorkerHostCallExecutor
} from './parent-process/plugin-host-process-types'
import type { PluginWorkerPanelPost } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { errorMessage } from '../../../shared/errors/error-message'
import { PluginWorkerSlots } from './worker-supervision/plugin-worker-slot-pool'
import {
  startPluginWorkerAttempt,
  type PluginWorkerAdmission,
  type PluginWorkerFactory,
  type PluginWorkerSpawnSpec,
  type StartedPluginWorker
} from './worker-supervision/plugin-worker-startup'
import { runPluginWorkerRestartLoop } from './worker-supervision/plugin-worker-restart-loop'
import { pluginWorkerSpawnSpecsEqual } from './worker-admission/plugin-worker-spawn-spec'
import {
  forgetPluginWorkerGenerationIfIdle,
  nextPluginWorkerGeneration
} from './worker-supervision/plugin-worker-generation-retention'
import { finishPluginWorkerActivation } from './worker-supervision/plugin-worker-lifecycle'
import { PluginWorkerRestartingError } from './worker-supervision/plugin-worker-restarting-error'
import { PluginWorkerRefusedError } from './worker-supervision/plugin-worker-refused-error'
import { PluginWorkerIdleClock } from './worker-supervision/plugin-worker-idle-clock'

/** Longer than a close and a kill take. */
const PREDECESSOR_LATE_MS = 10_000

export type PluginWorkerManagerOptions = {
  entryPath: string
  maxActive?: number
  idleReapMs?: number
  workerFactory?: PluginWorkerFactory
  executeHostCall: (
    pluginKey: string,
    method: string,
    params: unknown,
    signal?: AbortSignal
  ) => ReturnType<PluginWorkerHostCallExecutor>
  onPanelPost?: (pluginKey: string, post: PluginWorkerPanelPost) => void
  log: (pluginKey: string) => (level: 'info' | 'warn' | 'error', line: string) => void
  onWorkerStateChange: (pluginKey: string) => void
  /** A worker exited, was reaped or was stopped, so it holds nothing it was sent. */
  onWorkerStopped?: (pluginKey: string) => void
}

type ActivationRecord = {
  spec: PluginWorkerSpawnSpec
  generation: number
  controller: AbortController
  task: Promise<PluginWorkerHandle>
}

export class PluginWorkerManager {
  private readonly supervisor = new PluginSupervisor()
  private readonly workers = new Map<string, StartedPluginWorker>()
  private readonly activations = new Map<string, ActivationRecord>()
  private readonly known = new Map<string, PluginWorkerAdmission>()
  private readonly generations = new Map<string, number>()
  private readonly stoppingWorkers = new Set<Promise<void>>()
  /** Connection holders on their way out; the next worker of the same plugin waits for them. */
  private readonly closing = new Map<string, { handle: PluginWorkerHandle; done: Promise<void> }>()
  private readonly slots: PluginWorkerSlots
  private readonly idleClock: PluginWorkerIdleClock
  private disposed = false
  /** Set at quit; shortens every close, also one that a cancelled start still has to ask for. */
  private closeWithinMs: number | undefined

  constructor(private readonly options: PluginWorkerManagerOptions) {
    this.slots = new PluginWorkerSlots(options.maxActive ?? PLUGIN_WORKER_MAX_ACTIVE_DEFAULT)
    this.idleClock = new PluginWorkerIdleClock(options.idleReapMs ?? PLUGIN_WORKER_IDLE_REAP_MS)
  }

  /** The live worker, without starting one. */
  runningHandle(pluginKey: string): PluginWorkerHandle | null {
    return this.workers.get(pluginKey)?.handle ?? null
  }

  runState(pluginKey: string): PluginRunState {
    return this.supervisor.getState(pluginKey)
  }

  refusal(pluginKey: string): string | null {
    return this.supervisor.refusal(pluginKey)
  }

  restartCount(pluginKey: string): number {
    return this.supervisor.restartCount(pluginKey)
  }

  trackedSpecs(): ReadonlyMap<string, PluginWorkerSpawnSpec> {
    return new Map([...this.known].map(([key, { spec }]) => [key, spec]))
  }

  /** @internal - exposed for lifecycle retention tests. */
  generationCountForTests(): number {
    return this.generations.size
  }

  async ensureActive(
    spec: PluginWorkerSpawnSpec,
    admission: Omit<PluginWorkerAdmission, 'spec'> = { assertApproved: () => undefined }
  ): Promise<PluginWorkerHandle> {
    if (this.disposed) {
      throw new Error('plugin workers are shut down')
    }
    if (this.supervisor.getState(spec.pluginKey) === 'errored') {
      throw new Error(
        this.refusal(spec.pluginKey) ??
          `plugin ${spec.pluginKey} is errored after repeated failures`
      )
    }
    for (;;) {
      // Removal may finish while a stale revision waits for its worker to stop.
      admission.assertApproved()
      const existing = this.workers.get(spec.pluginKey)
      const pending = this.activations.get(spec.pluginKey)
      const activeSpec = existing?.spec ?? pending?.spec
      if (!activeSpec) {
        break
      }
      if (pluginWorkerSpawnSpecsEqual(activeSpec, spec) && !pending?.controller.signal.aborted) {
        if (
          !existing &&
          spec.holdsConnection &&
          this.supervisor.getState(spec.pluginKey) === 'restarting'
        ) {
          throw new PluginWorkerRestartingError(spec.pluginKey)
        }
        return existing?.handle ?? pending!.task
      }
      // Refresh may replace a dev manifest mid-activation, and an aborted activation must not be joined; cancel and recheck.
      await this.deactivate(spec.pluginKey)
      if (this.disposed) {
        throw new Error('plugin workers are shut down')
      }
    }
    const generation = this.nextGeneration(spec.pluginKey)
    this.known.set(spec.pluginKey, { ...admission, spec })
    this.supervisor.markRunning(spec.pluginKey, { resetRestarts: true })
    return this.beginActivation(spec, generation)
  }

  private beginActivation(
    spec: PluginWorkerSpawnSpec,
    generation: number,
    firstRestart?: Extract<PluginRestartDecision, { restart: true }>
  ): Promise<PluginWorkerHandle> {
    const controller = new AbortController()
    const task = this.activate(spec, generation, controller.signal, firstRestart)
    const record: ActivationRecord = { spec, generation, controller, task }
    this.activations.set(spec.pluginKey, record)
    void task.then(
      () => finishPluginWorkerActivation(this.activations, spec.pluginKey, record),
      () => finishPluginWorkerActivation(this.activations, spec.pluginKey, record)
    )
    return task
  }

  private async activate(
    spec: PluginWorkerSpawnSpec,
    generation: number,
    signal: AbortSignal,
    firstRestart?: Extract<PluginRestartDecision, { restart: true }>
  ): Promise<PluginWorkerHandle> {
    const log = this.options.log(spec.pluginKey)
    return runPluginWorkerRestartLoop({
      signal,
      firstRestart,
      assertActive: () => this.throwIfCancelled(spec.pluginKey, generation, signal),
      start: async () => {
        const predecessor = this.closing.get(spec.pluginKey)
        if (predecessor) {
          const late = setTimeout(
            () =>
              log('warn', 'the process before has not ended yet; the plugin starts once it has'),
            PREDECESSOR_LATE_MS
          )
          await predecessor.done.finally(() => clearTimeout(late))
        }
        const worker = await startPluginWorkerAttempt({
          spec,
          generation,
          signal,
          slots: this.slots.for(spec, log),
          entryPath: this.options.entryPath,
          factory: this.options.workerFactory,
          executeHostCall: (method, params, callSignal) =>
            this.options.executeHostCall(spec.pluginKey, method, params, callSignal),
          onPanelPost: (post) => this.options.onPanelPost?.(spec.pluginKey, post),
          log,
          assertActive: () => this.throwIfCancelled(spec.pluginKey, generation, signal),
          verifyBeforeSpawn: this.known.get(spec.pluginKey)?.verifyBeforeSpawn,
          checkReady: spec.holdsConnection ? this.known.get(spec.pluginKey)?.checkReady : undefined,
          close: (handle) => this.closeWorker(spec, handle),
          onExit: (record, code) => this.handleUnexpectedExit(spec.pluginKey, record, code)
        })
        this.workers.set(spec.pluginKey, worker)
        this.idleClock.watchFrom(Date.now())
        const earlyExit = worker.completeStart()
        if (earlyExit.exited) {
          this.detachWorker(spec.pluginKey, worker)
          throw new Error(`worker exited immediately after ready (code ${earlyExit.code})`)
        }
        this.supervisor.markRunning(spec.pluginKey)
        this.options.onWorkerStateChange(spec.pluginKey)
        return worker.handle
      },
      recordFailure: (error) => {
        if (spec.holdsConnection && error instanceof PluginWorkerRefusedError) {
          this.supervisor.markRefused(spec.pluginKey, error.message)
          log('error', error.message)
          this.options.onWorkerStateChange(spec.pluginKey)
          throw error
        }
        const decision = this.recordFailure(spec, 'worker failed to start', error)
        if (decision.restart && spec.holdsConnection) {
          // Why a new activation: callers waiting on this one must not sit out pauses without end.
          void this.beginActivation(spec, generation, decision).catch(() => undefined)
          throw new PluginWorkerRestartingError(spec.pluginKey)
        }
        return decision
      },
      erroredError: (error) =>
        new Error(
          `plugin ${spec.pluginKey} is errored after repeated failures: ${errorMessage(error)}`
        )
    })
  }

  private handleUnexpectedExit(
    pluginKey: string,
    record: StartedPluginWorker,
    code: number | null
  ): void {
    if (!this.detachWorker(pluginKey, record)) {
      return
    }
    if (this.isCancelled(pluginKey, record.generation)) {
      return
    }
    const decision = this.recordFailure(record.spec, `worker exited unexpectedly (code ${code})`)
    if (decision.restart) {
      this.beginActivation(record.spec, record.generation, decision)
    }
  }

  private recordFailure(
    { pluginKey, holdsConnection }: PluginWorkerSpawnSpec,
    context: string,
    error?: unknown
  ): PluginRestartDecision {
    const decision = this.supervisor.markExited(pluginKey, {
      crashed: true,
      alwaysRestart: holdsConnection
    })
    this.options.onWorkerStateChange(pluginKey)
    if (decision.restart) {
      this.options.log(pluginKey)(
        'warn',
        `${context}${error ? `: ${errorMessage(error)}` : ''}; restart ${decision.attempt} in ${decision.delayMs}ms`
      )
    } else if (decision.state === 'errored') {
      this.options.log(pluginKey)('error', `${context}; marked errored after repeated failures`)
    }
    return decision
  }

  private detachWorker(pluginKey: string, record: StartedPluginWorker): boolean {
    if (this.workers.get(pluginKey) !== record) {
      return false
    }
    this.workers.delete(pluginKey)
    record.lease.release()
    this.options.onWorkerStopped?.(pluginKey)
    return true
  }

  async deactivate(pluginKey: string): Promise<void> {
    this.nextGeneration(pluginKey)
    const activation = this.activations.get(pluginKey)
    activation?.controller.abort()
    const record = this.workers.get(pluginKey)
    if (record) {
      this.workers.delete(pluginKey)
    }
    this.supervisor.reset(pluginKey)
    this.known.delete(pluginKey)
    const disposing = record && this.closeWorker(record.spec, record.handle)
    await Promise.all([
      activation?.task.catch(() => undefined),
      disposing,
      this.closing.get(pluginKey)?.done
    ])
    record?.lease.release()
    this.forgetGenerationIfIdle(pluginKey)
    this.options.onWorkerStopped?.(pluginKey)
  }

  private closeWorker(
    { pluginKey, holdsConnection }: PluginWorkerSpawnSpec,
    handle: PluginWorkerHandle
  ): Promise<void> {
    const disposing = handle.dispose(this.closeWithinMs).catch(() => undefined)
    if (!holdsConnection) {
      return disposing
    }
    const done = disposing.finally(() => {
      if (this.closing.get(pluginKey)?.done === done) {
        this.closing.delete(pluginKey)
      }
    })
    this.closing.set(pluginKey, { handle, done })
    return done
  }

  reapIdle(now = Date.now()): void {
    for (const [pluginKey, record] of this.idleClock.idleWorkers(this.workers, now)) {
      this.nextGeneration(pluginKey)
      this.known.delete(pluginKey)
      this.workers.delete(pluginKey)
      this.options.onWorkerStopped?.(pluginKey)
      this.supervisor.markExited(pluginKey, { crashed: false })
      this.options.log(pluginKey)('info', 'worker reaped after idle period')
      this.options.onWorkerStateChange(pluginKey)
      const stopping = record.handle
        .dispose()
        .catch(() => undefined)
        .finally(() => record.lease.release())
      this.stoppingWorkers.add(stopping)
      void stopping.then(() => {
        this.stoppingWorkers.delete(stopping)
        this.forgetGenerationIfIdle(pluginKey)
      })
    }
  }

  async disposeAll(closeWithinMs?: number): Promise<void> {
    this.disposed = true
    this.closeWithinMs = closeWithinMs
    const pluginKeys = new Set([...this.activations.keys(), ...this.workers.keys()])
    for (const key of pluginKeys) {
      this.nextGeneration(key)
    }
    const activations = [...this.activations.values()]
    for (const activation of activations) {
      activation.controller.abort()
    }
    this.slots.dispose()
    const workers = [...this.workers.values()]
    this.workers.clear()
    this.known.clear()
    const stoppingWorkers = [...this.stoppingWorkers]
    await Promise.all([
      ...stoppingWorkers,
      ...[...this.closing.values()].map(({ handle }) =>
        handle.dispose(closeWithinMs).catch(() => undefined)
      ),
      ...activations.map((activation) => activation.task.catch(() => undefined)),
      ...workers.map(async (record) => {
        await record.handle.dispose(closeWithinMs).catch(() => undefined)
        record.lease.release()
      })
    ])
  }

  private nextGeneration(pluginKey: string): number {
    return nextPluginWorkerGeneration(pluginKey, this.generations)
  }

  private forgetGenerationIfIdle(pluginKey: string): void {
    forgetPluginWorkerGenerationIfIdle(
      pluginKey,
      this.activations,
      this.workers,
      this.known,
      this.generations
    )
  }

  private isCancelled(pluginKey: string, generation: number, signal?: AbortSignal): boolean {
    return (
      this.disposed || signal?.aborted === true || this.generations.get(pluginKey) !== generation
    )
  }

  private throwIfCancelled(pluginKey: string, generation: number, signal: AbortSignal): void {
    if (this.isCancelled(pluginKey, generation, signal)) {
      throw new Error('plugin worker activation was cancelled')
    }
    // Why: a revoked plugin must stop (re)starting, not count as a crash.
    this.known.get(pluginKey)?.assertApproved()
  }
}
