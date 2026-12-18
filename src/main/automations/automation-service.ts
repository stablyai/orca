import { AutomationDispatchCancelledError } from './dispatch/automation-dispatch-cancelled-error'
import * as policy from '../../shared/orca-profiles/managed-device-policy'
import type { Store } from '../persistence/loading-store/store'
import * as history from '../../shared/automations/history/automation-run'
import type { Automation } from '../../shared/automations/automation-definition'
import * as targets from './ownership/run-target-resolution'
import { writeAutomationRunUsage } from './run-history/run-usage-collection'
import type * as Launch from './launch/automation-launch'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { createCoalescingKeyedRunner } from '../../shared/concurrency/coalescing-keyed-runner'
import { clearAutomationDispatchTokens } from './ownership/dispatch-tokens'
import { AutomationRunCompletionWatcher } from './observation/run-completion-watcher'
import * as restart from './dispatch/automation-restart-catch-up'
import { createAutomationRunWriter, type AutomationRunWriter } from './run-history/run-writer'
import * as refusal from './dispatch/dispatch-refusal'
import type { RunTerminalRetention } from './terminal-retention/run-terminal-retention'
import { AutomationWakeGate } from './dispatch/automation-wake-settle'
import type { AutomationsChangedPayload } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import * as triggers from './automation-trigger-runs'
import * as due from './automation-due-runs'
import type { AutomationServiceOptions } from './automation-service-options'

type Run = history.AutomationRun
const DEFAULT_TICK_MS = 60 * 1000
const restricted = () => policy.isDeviceRestricted('disableUnattendedAgents')

export class AutomationService {
  private started = false
  private readonly tickMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly duePasses = createCoalescingKeyedRunner<void>()
  private stopped = false
  private dispatchGeneration = 0
  private readonly allowRemoteHostScheduling: boolean
  /** Settled by the first admitted pass: held rows rerun within Grace, stranded owners hear of it. */
  private restartCatchUp: restart.RestartCatchUp | null = null
  private readonly automationLanes = new Map<string, Promise<void>>()
  /** Shares this service's lanes and tick; `drain` closes unused completed run terminals. */
  readonly runTerminalRetention: RunTerminalRetention | null
  /** A bot's waits: their cards in its Chat, their expiry and removal. */
  once: triggers.AutomationOnceEffects | null = null
  /** Other schedules on this tick, such as bots' Look around; called while the scheduler runs. */
  onTick: (() => void) | null = null
  private readonly runs: AutomationRunWriter
  private completionWatcher: AutomationRunCompletionWatcher | null
  /** Desktop automation traffic holds this lease to defer queued external probes. */
  externalProbePriority: (<T>(run: () => T) => T) | null = null
  readonly wakeGate = new AutomationWakeGate()

  constructor(
    private readonly store: Store,
    private readonly opts: AutomationServiceOptions = {}
  ) {
    this.tickMs = opts.tickMs ?? DEFAULT_TICK_MS
    this.allowRemoteHostScheduling = opts.allowRemoteHostScheduling ?? false
    this.runs = createAutomationRunWriter(store, opts.onAutomationsChanged ?? null)
    this.completionWatcher = this.createCompletionWatcher()
    this.runTerminalRetention = opts.runTerminalRetention?.(this) ?? null
  }

  private createCompletionWatcher() {
    const { terminalObserver, isHostQuitting } = this.opts
    return terminalObserver
      ? new AutomationRunCompletionWatcher({
          observer: terminalObserver,
          readRun: (automationId, runId) =>
            this.store.listAutomationRuns(automationId).find((entry) => entry.id === runId) ?? null,
          markDispatchResult: (result, onAccepted) => this.markDispatchResult(result, onAccepted),
          isSurfaceReady: () => restricted() && !this.stopped && Boolean(this.availableLauncher()),
          isHostQuitting
        })
      : null
  }

  publishAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.opts.onAutomationsChanged?.(payload)
  }

  start(): void {
    if (this.started) {
      return
    }
    if (this.stopped) {
      this.completionWatcher = this.createCompletionWatcher()
    }
    this.started = true
    this.stopped = false
    const { store, completionWatcher, runTerminalRetention: retention } = this
    const startTimer = (tick: () => void) => setInterval(tick, this.tickMs)
    if (restricted()) {
      restart.reconcileRestrictedRestart(store, completionWatcher, this.opts.onRunNotLaunched)
      void due.finalizeFinishedWaits(this.triggerRunContext(), this.generationGuard())
      this.timer = retention && startTimer(() => void retention.sweep())
      return
    }
    this.timer = startTimer(() => {
      this.onTick?.()
      void this.evaluateDueRuns()
      void retention?.sweep()
    })
    this.restartCatchUp = restart.reconcileScheduledRestart(store, completionWatcher)
    if (this.availableLauncher()) {
      void this.evaluateDueRuns()
    }
  }

  stop(): void {
    this.started = false
    this.stopped = true
    this.dispatchGeneration += 1
    this.completionWatcher?.dispose()
    clearInterval(this.timer ?? undefined)
    this.timer = null
  }

  private generationGuard(generation = this.dispatchGeneration) {
    return () => !this.stopped && generation === this.dispatchGeneration
  }

  async runNow(automationId: string, startedBy?: history.AutomationRunStarter): Promise<Run> {
    policy.assertDeviceAllows('disableUnattendedAgents')
    const generation = this.dispatchGeneration
    const { store, allowRemoteHostScheduling } = this
    const listed = store.listAutomations().find((entry) => entry.id === automationId)
    if (!listed) {
      throw new Error('Automation not found.')
    }
    const automation = targets.captureLegacyRunTarget(store, listed, allowRemoteHostScheduling)
    const target = this.resolveTarget(automation)
    const run = await this.runs.createRun(
      automation,
      Date.now(),
      'manual',
      triggers.latestAutomationEvent(store, automation),
      undefined,
      startedBy
    )
    // The saved pending row is the acknowledgement; the lane owns execution behind earlier launches.
    this.launchInLane(automation, run, target, generation)
    return run
  }

  /** Detached so due runs start together; every failure after createRun settles the row. */
  private launchInLane(
    automation: Automation,
    run: Run,
    target: targets.AutomationRunTargetResult,
    generation: number,
    afterCreate?: () => Promise<unknown>
  ): void {
    void (async () => {
      // A blocked lane must not defer the schedule advance.
      await afterCreate?.()
      await this.requestDispatch(automation, run, target, generation)
    })()
      .catch((error: unknown) => this.recordFailedLaunch(run, generation, error))
      .catch((writeError: unknown) =>
        console.error('[automations] could not record a failed launch', writeError)
      )
  }

  /** Only an unlaunched run of this generation fails; a flush error after launch is not a launch failure. */
  private recordFailedLaunch(run: Run, generation: number, error: unknown) {
    const current = this.store.listAutomationRuns(run.automationId).find((r) => r.id === run.id)
    if (
      (current?.status === 'pending' || current?.status === 'dispatching') &&
      !this.stopped &&
      generation === this.dispatchGeneration &&
      !(error instanceof AutomationDispatchCancelledError)
    ) {
      return this.markDispatchResult({
        runId: run.id,
        status: 'dispatch_failed',
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return undefined
  }

  /** One run per source event; null when the automation no longer takes it (removed, paused, trigger gone). */
  runForEvent(automationId: string, event: AutomationRunEvent, gate?: triggers.EventRunOptions) {
    return restricted()
      ? Promise.resolve(null)
      : triggers.runForEvent(this.triggerRunContext(), automationId, event, gate)
  }

  async recordRefusedRun(automationId: string): Promise<void> {
    const automation = this.store.listAutomations().find((entry) => entry.id === automationId)
    if (automation) {
      await refusal.recordRefusedAutomationRun({
        store: this.store,
        runs: this.runs,
        automation,
        allowRemoteHostScheduling: this.allowRemoteHostScheduling
      })
    }
  }

  async runPrecheck(automationId: string, runId: string) {
    policy.assertDeviceAllows('disableUnattendedAgents')
    const { runAutomationRequestPrecheck } = await import('./dispatch/automation-dispatch-request')
    return runAutomationRequestPrecheck(this.store, automationId, runId, (automation) =>
      this.resolveTarget(automation)
    )
  }

  async markDispatchResult(
    result: history.AutomationDispatchResult,
    onAccepted?: (run: Run) => void
  ): Promise<Run> {
    const isActive = this.generationGuard()
    const { store, runs } = this
    const { run, committed } = await runs.commitRun(result, onAccepted)
    if (!committed) {
      return run
    }
    clearAutomationDispatchTokens(run.automationId, run.id)
    if (!history.isFinalAutomationRunStatus(run.status)) {
      if (run.status === 'dispatched') {
        this.completionWatcher?.watch(run)
      }
      return run
    }
    this.completionWatcher?.forget(run.id)
    // Duplicate completion effects must not recalculate usage with a later attribution window.
    const { claudeUsage = null, codexUsage = null } = this.opts
    const settled = run.usage
      ? run
      : await writeAutomationRunUsage({ store, runs, run, claudeUsage, codexUsage })
    if (restricted() && isActive()) {
      void due.finalizeFinishedWait(this.triggerRunContext(), settled.automationId, isActive)
    }
    return settled
  }

  /** A tick during a pass queues one more pass at that tick's time; later ticks replace it, so a pass spanning two or more ticks catches up only the newest one. */
  private evaluateDueRuns(): Promise<void> {
    const now = Date.now()
    return this.duePasses('due', 'due', async () => {
      // A run started in a dark wake is cut off by the next sleep.
      if (this.stopped || !this.wakeGate.admits(this.store)) {
        return
      }
      if (this.availableLauncher()) {
        this.completionWatcher?.markTerminalSurfaceReady()
      }
      const pass = {
        ctx: this.triggerRunContext(this.wakeGate.takeDelayMs(now, this.tickMs)),
        now,
        isActive: this.generationGuard(),
        captureTarget: (listed: Automation) =>
          targets.captureLegacyRunTarget(this.store, listed, this.allowRemoteHostScheduling),
        alert: (automation: Automation) => this.opts.onRunNotLaunched?.(automation)
      }
      const catchUp = this.restartCatchUp
      this.restartCatchUp = null
      await restart.settleRestartCatchUp(catchUp, pass)
      await due.runDueAutomations(pass)
    }).catch((error: unknown) => console.error('[automations] scheduler pass failed', error))
  }

  /** Captures the dispatch generation, so a stop() while it waits cancels the launch. */
  private triggerRunContext(wakeGateDelayMs = 0): triggers.AutomationTriggerRunContext {
    const generation = this.dispatchGeneration
    return {
      store: this.store,
      runs: this.runs,
      wakeGateDelayMs,
      inLane: (automationId, operation) => this.runInAutomationLane(automationId, operation),
      describeRefusal: (target) => {
        const canDispatch = refusal.canDispatchTo(
          { repo: Boolean(this.availableLauncher()), bot: Boolean(this.opts.botDispatcher) },
          target
        )
        return refusal.describeScheduledTickRefusal(this.store, { target, canDispatch })
      },
      resolveTarget: (automation) => this.resolveTarget(automation),
      dispatch: (automation, run, target) =>
        this.requestDispatch(automation, run, target, generation),
      launch: (automation, run, target, afterCreate) =>
        this.launchInLane(automation, run, target, generation, afterCreate),
      once: this.once
    }
  }

  private resolveTarget(automation: Automation): targets.AutomationRunTargetResult {
    return targets.resolveAutomationRunTarget(this.store, automation, {
      allowRemoteHostScheduling: this.allowRemoteHostScheduling
    })
  }

  /** The terminal launcher, while a window graph can hold run terminals. */
  private availableLauncher(): Launch.AutomationLauncher | null {
    return this.opts.terminalLauncher?.available() ? this.opts.terminalLauncher.launch : null
  }

  /** Serialize dispatch and retention per automation until launch, without holding the lane during agent work. */
  runInAutomationLane<T>(automationId: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.automationLanes, automationId, operation)
  }

  private requestDispatch(
    automation: Automation,
    run: Run,
    target: targets.AutomationRunTargetResult,
    generation: number
  ): Promise<Run> {
    return this.runInAutomationLane(automation.id, async () => {
      const { requestAutomationDispatch } = await import('./dispatch/automation-dispatch-request')
      return requestAutomationDispatch(
        {
          store: this.store,
          runs: this.runs,
          isActive: this.generationGuard(generation),
          launcher: () => this.availableLauncher(),
          botDispatcher: this.opts.botDispatcher ?? null,
          chatDispatcher:
            this.allowRemoteHostScheduling || this.availableLauncher()
              ? (this.opts.chatDispatcher ?? null)
              : null,
          resolveTarget: (current) => this.resolveTarget(current),
          ...(this.opts.onRunRefused ? { onRunRefused: this.opts.onRunRefused } : {}),
          onLaunchTimedOut: () => this.opts.onRunNotLaunched?.(automation),
          runPrecheck: () => this.runPrecheck(automation.id, run.id),
          markDispatchResult: (result) => this.markDispatchResult(result),
          watchRun: (dispatched) => this.completionWatcher?.watch(dispatched)
        },
        automation,
        run,
        target
      )
    })
  }
}
