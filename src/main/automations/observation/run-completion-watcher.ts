import type { Automation } from '../../../shared/automations/automation-definition'
import {
  automationInputWaitTimeoutMs,
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunInputRequest,
  type AutomationRunOutputSnapshot
} from '../../../shared/automations/history/automation-run'
import type { AutomationRunFailureCodeFields } from '../../../shared/automations/history/automation-run-failure-copy'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { OnRunAccepted } from '../run-history/run-writer'
import { RetainedRunReconciler } from './retained-run-reconciliation'

export type AutomationRunCompletionObservation = {
  status: 'completed' | 'dispatch_failed'
  blockedReason?: string
  outputSnapshot?: AutomationRunOutputSnapshot | null
  error?: string | null
} & AutomationRunFailureCodeFields

export type AutomationRunTerminalObserver = {
  /** Only an accepted failure may notify the owner. */
  onBlocked?: (run: AutomationRun, blockedReason: string, error: string) => void
  /** Null also covers terminals that have not reattached yet. */
  resolveRunTerminal: (run: AutomationRun) => string | null
  observeCompletion: (
    handle: string,
    options: AutomationRunObservationOptions
  ) => Promise<AutomationRunCompletionObservation>
  /** A run started waiting for the user; not called again for the same wait after a restart. */
  onRunWaitingForInput?: (run: AutomationRun, automation: Automation | null) => void
}

export type AutomationRunObservationOptions = {
  signal: AbortSignal
  run?: AutomationRun
  /** Reports the agent blocking on the user (a request) or moving past it (null). */
  onWaitingForInput?: (request: AutomationRunInputRequest | null) => void
  /** How long a wait may last before the run fails; absent means the default. */
  inputWaitTimeoutMs?: number
}

export function describeStrandedAutomationRun(run: AutomationRun): string {
  if (run.status === 'pending') {
    return 'Topo stopped before this run could launch.'
  }
  if (run.status === 'dispatching') {
    return 'Topo stopped before this run reported that its agent started.'
  }
  return 'Topo lost the terminal for this run before it reported completion.'
}

function sameInputRequest(
  a: AutomationRunInputRequest | null | undefined,
  b: AutomationRunInputRequest
): boolean {
  return a?.kind === b.kind && a.detail === b.detail
}

// Log transport tokens while keeping run history readable.
function describeObservationError(error: unknown): string {
  console.error('[automations] run completion observation failed:', error)
  return 'Topo stopped watching this run before it reported completion.'
}

type MarkWatchedDispatchResult = (
  result: AutomationDispatchResult,
  onAccepted?: OnRunAccepted
) => Promise<unknown>

export class AutomationRunCompletionWatcher {
  private readonly observer: AutomationRunTerminalObserver
  private readonly readRun: (automationId: string, runId: string) => AutomationRun | null
  private readonly markDispatchResult: MarkWatchedDispatchResult
  private readonly readAutomation: ((automationId: string) => Automation | null) | undefined
  private readonly watching = new Map<string, AbortController>()
  private readonly isHostQuitting: () => boolean
  private readonly reconciler: RetainedRunReconciler
  private disposed = false

  constructor(opts: {
    observer: AutomationRunTerminalObserver
    readRun: (automationId: string, runId: string) => AutomationRun | null
    markDispatchResult: MarkWatchedDispatchResult
    /** True once a quit or update restart is under way, before will-quit disposes us. */
    isHostQuitting?: () => boolean
    /** Supplies the per-automation input wait timeout and the name notices show. */
    readAutomation?: (automationId: string) => Automation | null
  }) {
    this.observer = opts.observer
    this.readRun = opts.readRun
    this.markDispatchResult = opts.markDispatchResult
    this.isHostQuitting = opts.isHostQuitting ?? (() => false)
    this.readAutomation = opts.readAutomation
    this.reconciler = new RetainedRunReconciler({
      attach: (run) => this.attachRetainedRun(run),
      stillRetained: (run) => {
        const current = this.readRun(run.automationId, run.id)
        return Boolean(current && !isFinalAutomationRunStatus(current.status))
      },
      strand: (run) => this.strand(run)
    })
  }

  private strand(run: AutomationRun): void {
    void this.finalize(run, {
      status: 'dispatch_failed',
      error: describeStrandedAutomationRun(run)
    }).catch((error) => {
      console.error('[automations] failed to reconcile stranded run:', error)
    })
  }

  /** Leave unresolved terminals for startup reconciliation. */
  watch(run: AutomationRun): void {
    if (this.disposed || this.watching.has(run.id)) {
      return
    }
    const handle = this.observer.resolveRunTerminal(run)
    if (handle) {
      this.startWatch(run, handle)
    }
  }

  private attachRetainedRun(run: AutomationRun): boolean {
    if (this.disposed) {
      return false
    }
    if (this.watching.has(run.id)) {
      return true
    }
    const handle = this.observer.resolveRunTerminal(run)
    if (!handle) {
      return false
    }
    this.startWatch(run, handle)
    return true
  }

  private startWatch(run: AutomationRun, handle: string): void {
    const controller = new AbortController()
    this.watching.set(run.id, controller)
    void this.observeUntilTerminal(run, handle, controller).finally(() => {
      if (this.watching.get(run.id) === controller) {
        this.watching.delete(run.id)
      }
    })
  }

  private async observeUntilTerminal(
    run: AutomationRun,
    handle: string,
    controller: AbortController
  ): Promise<void> {
    let observation: AutomationRunCompletionObservation
    let waitWrites: Promise<void> = Promise.resolve()
    const onWaitingForInput = (request: AutomationRunInputRequest | null): void => {
      // Serialize so a quick answer cannot land before the wait it ends.
      waitWrites = waitWrites
        .then(() => (controller.signal.aborted ? undefined : this.recordWait(run, request)))
        .catch((error: unknown) => {
          console.error('[automations] could not record a run waiting for input:', error)
        })
    }
    try {
      observation = await this.observer.observeCompletion(handle, {
        signal: controller.signal,
        run: this.readRun(run.automationId, run.id) ?? run,
        onWaitingForInput,
        inputWaitTimeoutMs: automationInputWaitTimeoutMs(
          this.readAutomation?.(run.automationId)?.inputWaitTimeoutMinutes
        )
      })
    } catch (error) {
      // Electron emits the last window's 'closed', then window-all-closed -> before-quit in the same task; yield so that quit lands, then leave the run to startup.
      await yieldToEventLoop()
      if (controller.signal.aborted || this.isHostQuitting()) {
        return
      }
      observation = { status: 'dispatch_failed', error: describeObservationError(error) }
    }
    await waitWrites
    // A workflow's next step may start watching this run before finalize returns.
    if (this.watching.get(run.id) === controller) {
      this.watching.delete(run.id)
    }
    try {
      await this.finalize(run, observation)
    } catch (error) {
      console.error('[automations] failed to persist watched run completion:', error)
    }
  }

  private async recordWait(
    run: AutomationRun,
    request: AutomationRunInputRequest | null
  ): Promise<void> {
    const current = this.readRun(run.automationId, run.id)
    if (!current || isFinalAutomationRunStatus(current.status)) {
      return
    }
    if (!request) {
      if (current.status === 'waiting_for_input') {
        await this.markDispatchResult({ runId: run.id, status: 'dispatched' })
      }
      return
    }
    const previous = current.status === 'waiting_for_input' ? current.waitingForInput : null
    if (sameInputRequest(previous, request)) {
      return
    }
    // A restart re-reports the same wait; keep its start so the timeout still counts from it.
    const waitingForInput = { ...request, since: previous?.since ?? request.since }
    await this.markDispatchResult({ runId: run.id, status: 'waiting_for_input', waitingForInput })
    const updated = this.readRun(run.automationId, run.id)
    if (!previous && updated?.status === 'waiting_for_input') {
      this.observer.onRunWaitingForInput?.(updated, this.readAutomation?.(run.automationId) ?? null)
    }
  }

  forget(runId: string): void {
    this.watching.get(runId)?.abort()
    this.watching.delete(runId)
  }

  /** Fail unclaimed rows now (no lane survives startup); reattach launched ones within the ready-surface grace. */
  reconcileRetainedRuns(runs: readonly AutomationRun[]): void {
    for (const run of runs) {
      if (run.status === 'pending') {
        this.strand(run)
      }
    }
    this.reconciler.reconcile(
      runs.filter(
        (run) =>
          run.status === 'dispatched' ||
          run.status === 'dispatching' ||
          run.status === 'waiting_for_input'
      )
    )
  }

  /** Call after renderer attachment or headless PTY adoption. */
  markTerminalSurfaceReady(): void {
    this.reconciler.markSurfaceReady()
  }

  dispose(): void {
    this.disposed = true
    this.reconciler.dispose()
    for (const controller of this.watching.values()) {
      controller.abort()
    }
    this.watching.clear()
  }

  private async finalize(
    run: AutomationRun,
    observation: AutomationRunCompletionObservation
  ): Promise<void> {
    // Preserve a final result already recorded.
    const current = this.readRun(run.automationId, run.id)
    if (!current || isFinalAutomationRunStatus(current.status)) {
      return
    }
    const result: AutomationDispatchResult = {
      runId: run.id,
      status: observation.status,
      workspaceId: current.workspaceId,
      sessionKind: current.sessionKind,
      chatSessionId: current.chatSessionId,
      terminalSessionId: current.terminalSessionId,
      terminalPaneKey: current.terminalPaneKey,
      terminalPtyId: current.terminalPtyId,
      outputSnapshot: observation.outputSnapshot ?? null,
      error: observation.error ?? null,
      errorCode: observation.errorCode ?? null,
      errorParams: observation.errorParams ?? null
    }
    await this.markDispatchResult(result, (accepted) => {
      if (
        observation.blockedReason &&
        accepted.status === 'dispatch_failed' &&
        accepted.error === result.error
      ) {
        this.observer.onBlocked?.(accepted, observation.blockedReason, accepted.error ?? '')
      }
    })
  }
}
