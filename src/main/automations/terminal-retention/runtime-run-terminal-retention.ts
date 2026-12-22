import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationService } from '../automation-service'
import { createRunTerminalRetention, type RunTerminalRetention } from './run-terminal-retention'
import { runPaneKeepsRunPty, runTabWasFocused } from './run-terminal-workspace-session'
import { observeRunSession, recordRunSession } from './runtime-run-session-state'
import { readTerminalSnapshot } from '../observation/runtime-terminal-run-observer'
import { automationRunChats, isChatRun, type RunChatSessions } from './automation-run-chats'

export type RunOwnHandleRuntime = Pick<
  OrcaRuntimeService,
  'getTerminalHandleForPaneKey' | 'getTerminalPtyIdForHandle' | 'getPtyLivenessVerdict'
>

export function runOwnHandle(runtime: RunOwnHandleRuntime, run: AutomationRun): string | null {
  const handle = run.terminalPaneKey
    ? runtime.getTerminalHandleForPaneKey(run.terminalPaneKey)
    : null
  // A closed pane's handle still resolves to its PTY for exit waits; only the exit verdict tells.
  return handle &&
    run.terminalPtyId &&
    runtime.getTerminalPtyIdForHandle(handle) === run.terminalPtyId &&
    runtime.getPtyLivenessVerdict(run.terminalPtyId)?.status !== 'exited'
    ? handle
    : null
}

/** Close the run's pane; true only once its PTY stopped or a durable kill will stop it, so a PTY
 *  still live or unverifiable stays tracked and the next sweep stops it again. */
async function closeRunPane(runtime: OrcaRuntimeService, handle: string): Promise<boolean> {
  const close = await runtime.closeTerminal(handle)
  return close.ptyStopVerdict === undefined || close.pendingKillRecorded === true
}

export function createRuntimeRunTerminalRetention(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService,
  chatsOf: (findAutomation: (automationId: string) => Automation | undefined) => RunChatSessions = (
    findAutomation
  ) => automationRunChats(runtime, findAutomation)
): RunTerminalRetention {
  const findAutomation = (automationId: string): Automation | undefined =>
    store.listAutomations().find((automation) => automation.id === automationId)
  const chats = chatsOf(findAutomation)
  // Shared workspaces must close run panes rather than accumulate sleeping tabs.
  const runOwnsWorkspace = (run: AutomationRun): boolean => {
    const provenance = run.workspaceId
      ? store.getWorktreeMeta(run.workspaceId)?.automationProvenance
      : undefined
    // Why: a client-origin label names another owner's run, never one of this host's.
    return provenance?.origin !== 'client' && provenance?.automationRunId === run.id
  }
  /** Preserve the resumable tab; false if another terminal is live or sleep fails. */
  const sleepRunWorkspace = async (run: AutomationRun): Promise<boolean> => {
    const ptyId = run.terminalPtyId
    if (!run.workspaceId || !ptyId) {
      return false
    }
    try {
      // Sleep only this PTY, preserving other live terminals and the agent resume state.
      const sleep = await runtime.sleepTerminalsForWorktree(`id:${run.workspaceId}`, {
        soleLivePtyId: ptyId
      })
      // A retry may find no live PTYs if an earlier sleep stopped the process before failing.
      const slept =
        sleep.livePtyIds.length === 0 ||
        (sleep.stoppedPtyIds.includes(ptyId) && !sleep.remainingLivePtyIds?.includes(ptyId))
      if (!slept) {
        return false
      }
    } catch (error) {
      console.error('[automations] could not sleep a run workspace:', error)
      return false
    }
    // Preserve tab and pane keys for resuming the slept agent.
    await service.markDispatchResult({ runId: run.id, status: run.status, terminalPtyId: null })
    return true
  }
  return createRunTerminalRetention({
    listRuns: (automationId) => store.listAutomationRuns(automationId),
    ownsRunChat: (run) => chats.owns(run),
    findAutomation,
    closeDefaults: () => {
      const settings = store.getSettings()
      return {
        idleMinutes: settings.automationRunIdleCloseMinutes,
        waitingMinutes: settings.automationRunWaitingCloseMinutes
      }
    },
    observeRunSession: (run) =>
      isChatRun(run) ? chats.observe(run) : observeRunSession(runtime, run),
    viewedNow: (run) =>
      isChatRun(run)
        ? chats.viewedNow(run)
        : Boolean(run.terminalPtyId && runtime.hasRawTerminalViewSubscriber(run.terminalPtyId)),
    closeRunTab: async (run, reason, observed) => {
      if (isChatRun(run)) {
        return (await chats.close(run, reason)) && 'closed'
      }
      const handle = runOwnHandle(runtime, run)
      if (!handle) {
        return false
      }
      // The run history keeps the last screen once the terminal is gone.
      const outputSnapshot = run.outputSnapshot ?? (await readTerminalSnapshot(runtime, handle))
      if (outputSnapshot && !run.outputSnapshot) {
        await service.markDispatchResult({
          runId: run.id,
          status: run.status,
          ...(run.dispatchedAt ? { dispatchedAt: run.dispatchedAt } : {}),
          outputSnapshot
        })
      }
      // A person may have opened or typed in it while the snapshot was read, or a reused run may
      // have sent it a new prompt.
      const current = observeRunSession(runtime, run)
      if (
        runOwnHandle(runtime, run) !== handle ||
        current.typedByUser ||
        current.phase !== observed.phase ||
        current.since !== observed.since ||
        Boolean(run.terminalPtyId && runtime.hasRawTerminalViewSubscriber(run.terminalPtyId))
      ) {
        return false
      }
      // A completed run's own workspace sleeps, as retention always did, so its tab stays resumable.
      if (run.status === 'completed' && runOwnsWorkspace(run)) {
        return (await sleepRunWorkspace(run)) && 'slept'
      }
      // Pane-scoped, so a person's split in the run's tab keeps running; the tab goes with its last pane.
      return (await closeRunPane(runtime, handle)) && 'closed'
    },
    recordRunSession: (run, session, closed, keepPane) =>
      recordRunSession(service, run, session, closed, keepPane),
    terminalClientUse: (run) => {
      if (runTabWasFocused(runtime, run)) {
        return 'used'
      }
      return run.terminalPtyId ? runtime.readTerminalClientUse(run.terminalPtyId) : 'unknown'
    },
    runTerminalAlive: (run) =>
      isChatRun(run) ? chats.open(run) : runOwnHandle(runtime, run) !== null,
    runPaneKept: (run) => !isChatRun(run) && runPaneKeepsRunPty(runtime, run),
    runPaneHoldsLiveWork: (run) =>
      !!run.terminalPaneKey &&
      runtime
        .getAgentStatusRowsForPane(run.terminalPaneKey)
        .some((row) => !row.providerSessionOnly && row.state !== 'done'),
    shellAloneAtPrompt: (run) =>
      run.terminalPtyId
        ? runtime.confirmTerminalShellAlone(run.terminalPtyId)
        : Promise.resolve(false),
    closeRunTerminal: async (run) => {
      const handle = runOwnHandle(runtime, run)
      if (!handle) {
        return false
      }
      // Preserve user-created splits in the same tab.
      return closeRunPane(runtime, handle)
    },
    runOwnsWorkspace,
    sleepRunWorkspace,
    inAutomationLane: (automationId, operation) =>
      service.runInAutomationLane(automationId, operation),
    forgetRunTerminal: async (run, keepPane) => {
      if (isChatRun(run)) {
        // Its tab closed without a run's timer, or as one asked.
        const closedReason = chats.closedReason(run)
        await recordRunSession(
          service,
          run,
          { phase: 'closed', since: Date.now(), ...(closedReason ? { closedReason } : {}) },
          // Its agent may still finish the turn and report the run's result.
          false
        )
        return
      }
      // An idle shell proves a dispatched run exited without a completion result.
      const unfinished = run.status === 'dispatched'
      await service.markDispatchResult({
        runId: run.id,
        status: unfinished ? 'dispatch_failed' : run.status,
        error: unfinished
          ? (run.error ?? 'The agent exited without reporting completion.')
          : run.error,
        ...(keepPane ? {} : { terminalSessionId: null, terminalPaneKey: null }),
        terminalPtyId: null,
        // A closed pane leaves no timer running; a slept one stays resumable.
        ...(!keepPane && run.session && run.session.phase !== 'closed'
          ? { session: { phase: 'closed' as const, since: Date.now() } }
          : {})
      })
    }
  })
}
