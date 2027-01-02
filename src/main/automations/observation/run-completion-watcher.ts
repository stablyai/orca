import {
  isFinalAutomationRunStatus,
  type AutomationDispatchResult,
  type AutomationRun,
  type AutomationRunOutputSnapshot
} from '../../../shared/automations/history/automation-run'
import type { AutomationRunFailureCodeFields } from '../../../shared/automations/history/automation-run-failure-copy'
import { runSessionClosedFailure } from '#shared/automations/history/automation-run-session'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { OnRunAccepted } from '../run-history/run-writer'
import { RetainedRunReconciler } from './retained-run-reconciliation'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'

export type AutomationRunCompletionObservation = {
  status: 'completed' | 'dispatch_failed'
  blockedReason?: string
  outputSnapshot?: AutomationRunOutputSnapshot | null
  error?: string | null
  claudeChatTurn?: AutomationClaudeChatTurn
} & AutomationRunFailureCodeFields

export type AutomationRunTerminalObserver = {
  /** Only an accepted failure may notify the owner. */
  onBlocked?: (run: AutomationRun, blockedReason: string, error: string) => void
  /** Null also covers terminals that have not reattached yet. */
  resolveRunTerminal: (run: AutomationRun, resuming?: boolean) => string | null
  observeCompletion: (
    handle: string,
    options: { signal: AbortSignal; run?: AutomationRun }
  ) => Promise<AutomationRunCompletionObservation>
}

export function describeStrandedAutomationRun(run: AutomationRun): string {
  if (run.status === 'pending') {
    return 'Orca stopped before this run could launch.'
  }
  if (run.status === 'dispatching') {
    return 'Orca stopped before this run reported that its agent started.'
  }
  return 'Orca lost the terminal for this run before it reported completion.'
}

// Log transport tokens while keeping run history readable.
function describeObservationError(error: unknown): string {
  console.error('[automations] run completion observation failed:', error)
  return 'Orca stopped watching this run before it reported completion.'
}

export type ObservedAutomationDispatchResult = AutomationDispatchResult &
  Pick<AutomationRunCompletionObservation, 'claudeChatTurn'>

type MarkWatchedDispatchResult = (
  result: ObservedAutomationDispatchResult,
  onAccepted?: OnRunAccepted
) => Promise<unknown>

export class AutomationRunCompletionWatcher {
  private readonly observer: AutomationRunTerminalObserver
  private readonly getRunsSnapshot: () => readonly AutomationRun[]
  private readonly activeBySnapshot = new WeakMap<
    readonly AutomationRun[],
    Map<string, AutomationRun>
  >()
  private readonly markDispatchResult: MarkWatchedDispatchResult
  private readonly watching = new Map<string, AbortController>()
  private readonly isHostQuitting: () => boolean
  private readonly pendingQuitResume?: () => Promise<void> | undefined
  private readonly reconciler: RetainedRunReconciler
  private disposed = false

  constructor(opts: {
    observer: AutomationRunTerminalObserver
    getRunsSnapshot: () => readonly AutomationRun[]
    markDispatchResult: MarkWatchedDispatchResult
    /** True once a quit or update restart is under way, before will-quit disposes us. */
    isHostQuitting?: () => boolean
    pendingQuitResume?: () => Promise<void> | undefined
  }) {
    this.observer = opts.observer
    this.getRunsSnapshot = opts.getRunsSnapshot
    this.markDispatchResult = opts.markDispatchResult
    this.isHostQuitting = opts.isHostQuitting ?? (() => false)
    this.pendingQuitResume = opts.pendingQuitResume
    this.reconciler = new RetainedRunReconciler({
      attach: (run) => this.attachRetainedRun(run),
      activeRuns: () => this.activeRuns(),
      strand: (run) => this.strand(run)
    })
  }

  private activeRuns(): ReadonlyMap<string, AutomationRun> {
    const runs = this.getRunsSnapshot()
    let active = this.activeBySnapshot.get(runs)
    if (!active) {
      active = new Map()
      for (const run of runs) {
        if (!isFinalAutomationRunStatus(run.status)) {
          active.set(run.id, run)
        }
      }
      this.activeBySnapshot.set(runs, active)
    }
    return active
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
    try {
      observation = await this.observer.observeCompletion(handle, {
        signal: controller.signal,
        run
      })
    } catch (error) {
      // Last-window close can start a quit later in this same task.
      await yieldToEventLoop()
      let resumed = false
      while (!controller.signal.aborted && this.isHostQuitting()) {
        const resume = this.pendingQuitResume?.()
        if (!resume) {
          return
        }
        await resume
        resumed = true
      }
      if (controller.signal.aborted) {
        return
      }
      if (resumed) {
        const current = this.activeRuns().get(run.id)
        if (!current) {
          return
        }
        const nextHandle = this.observer.resolveRunTerminal(current, true)
        if (nextHandle) {
          this.startWatch(current, nextHandle)
          return
        }
      }
      observation = { status: 'dispatch_failed', error: describeObservationError(error) }
    }
    try {
      const current = this.activeRuns().get(run.id)
      if (current) {
        await this.finalize(current, observation)
      }
    } catch (error) {
      console.error('[automations] failed to persist watched run completion:', error)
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
      runs.filter((run) => run.status === 'dispatched' || run.status === 'dispatching')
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
    current: AutomationRun,
    observation: AutomationRunCompletionObservation
  ): Promise<void> {
    // A timer's kill that was pending at its close ends the run as that close, not as a bare exit.
    const closedFailure =
      observation.status === 'dispatch_failed' &&
      !observation.blockedReason &&
      current.session?.closedReason &&
      current.session.phase !== 'closed'
        ? runSessionClosedFailure(current.session.closedReason)
        : null
    const result = {
      runId: current.id,
      status: observation.status,
      workspaceId: current.workspaceId,
      sessionKind: current.sessionKind,
      chatSessionId: current.chatSessionId,
      terminalSessionId: current.terminalSessionId,
      terminalPaneKey: current.terminalPaneKey,
      terminalPtyId: current.terminalPtyId,
      outputSnapshot: observation.outputSnapshot ?? null,
      error: closedFailure?.error ?? observation.error ?? null,
      errorCode: (closedFailure ? closedFailure.errorCode : observation.errorCode) ?? null,
      errorParams: (closedFailure ? closedFailure.errorParams : observation.errorParams) ?? null,
      providerDetail: observation.providerDetail ?? null,
      ...(observation.claudeChatTurn ? { claudeChatTurn: observation.claudeChatTurn } : {})
    } satisfies ObservedAutomationDispatchResult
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
