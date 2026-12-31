import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationRunCodedError } from '../../../shared/automations/history/automation-run-failure-copy'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import type { PtyHostPart } from '../../runtime/terminal/lifecycle/pty-host-part'
import type { AutomationService } from '../automation-service'
import {
  createRunTerminalRetention,
  type RunTerminalRetention,
  type RunTerminalRetentionDeps
} from './run-terminal-retention'
import { runPaneKeepsRunPty, runTabWasFocused } from './run-terminal-workspace-session'

export type RunOwnHandleRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalHandleForPaneKey' | 'getTerminalPtyIdForHandle'>
    ptyHost: Pick<PtyHostPart, 'getPtyLivenessVerdict'>
  }
}

/** Reject reused pane handles whose PTY no longer belongs to this run, or has exited. */
export function runOwnHandle(runtime: RunOwnHandleRuntime, run: AutomationRun): string | null {
  const handle = run.terminalPaneKey
    ? runtime.parts.records.getTerminalHandleForPaneKey(run.terminalPaneKey)
    : null
  // A closed pane's handle still resolves to its PTY for exit waits; only the exit verdict tells.
  return handle &&
    run.terminalPtyId &&
    runtime.parts.records.getTerminalPtyIdForHandle(handle) === run.terminalPtyId &&
    runtime.parts.ptyHost.getPtyLivenessVerdict(run.terminalPtyId)?.status !== 'exited'
    ? handle
    : null
}

export function createRuntimeRunTerminalRetention(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): RunTerminalRetention {
  const terminalClientUse: RunTerminalRetentionDeps['terminalClientUse'] = (run) => {
    if (runTabWasFocused(runtime.parts.sessions, run)) {
      return 'used'
    }
    return run.terminalPtyId
      ? runtime.parts.views.readTerminalClientUse(run.terminalPtyId)
      : 'unknown'
  }
  const runPaneHoldsLiveWork = (run: AutomationRun): boolean =>
    !!run.terminalPaneKey &&
    runtime.parts.agents
      .getAgentStatusRowsForPane(run.terminalPaneKey)
      .some((row) => !row.providerSessionOnly && row.state !== 'done')

  return createRunTerminalRetention({
    listRuns: (automationId) => store.listAutomationRuns(automationId),
    terminalClientUse,
    runTerminalAlive: (run) => runOwnHandle(runtime, run) !== null,
    runPaneKept: (run) => runPaneKeepsRunPty(runtime.parts.sessions, run),
    runPaneHoldsLiveWork,
    shellAloneAtPrompt: (run) =>
      run.terminalPtyId
        ? runtime.parts.agents.confirmTerminalShellAlone(run.terminalPtyId)
        : Promise.resolve(false),
    closeRunTerminal: async (run) => {
      const handle = runOwnHandle(runtime, run)
      if (!handle) {
        return false
      }
      // Preserve user-created splits in the same tab.
      await runtime.parts.tabClose.closeTerminal(handle)
      return true
    },
    // Shared workspaces must close run panes rather than accumulate sleeping tabs.
    runOwnsWorkspace: (run) => {
      const provenance = run.workspaceId
        ? store.getWorktreeMeta(run.workspaceId)?.automationProvenance
        : undefined
      // Why: a client-origin label names another owner's run, never one of this host's.
      return provenance?.origin !== 'client' && provenance?.automationRunId === run.id
    },
    sleepRunWorkspace: async (run) => {
      const ptyId = run.terminalPtyId
      if (!run.workspaceId || !ptyId) {
        return false
      }
      try {
        const worktree = `id:${run.workspaceId}`
        const sleep = await runtime.parts.stops.sleepTerminalsForWorktree(worktree, {
          soleLivePtyId: ptyId
        })
        // A retry may find no live PTYs if an earlier sleep stopped the process before failing.
        const slept =
          sleep.livePtyIds.length === 0 ||
          (sleep.stoppedPtyIds.includes(ptyId) && !sleep.remainingLivePtyIds?.includes(ptyId)) ||
          // Another live terminal keeps the workspace awake: only the run's own terminal sleeps.
          (sleep.stoppedPtyIds.length === 0 &&
            sleep.livePtyIds.includes(ptyId) &&
            (await runtime.parts.stops.sleepTerminalBesideOthers(
              worktree,
              ptyId,
              () => terminalClientUse(run) === 'unused' && !runPaneHoldsLiveWork(run)
            )))
        if (!slept) {
          return false
        }
      } catch (error) {
        console.error('[automations] could not sleep a run workspace:', error)
        return false
      }
      // Preserve tab and pane keys for resuming the slept agent.
      await service.markDispatchResult({
        runId: run.id,
        status: run.status,
        error: run.error,
        terminalPtyId: null
      })
      return true
    },
    inAutomationLane: (automationId, operation) =>
      service.runInAutomationLane(automationId, operation),
    forgetRunTerminal: async (run, keepPane) => {
      // An idle shell proves a dispatched run exited without a completion result.
      const unfinished = run.status === 'dispatched'
      const synthesized = unfinished && run.error == null
      await service.markDispatchResult({
        runId: run.id,
        status: unfinished ? 'dispatch_failed' : run.status,
        ...(synthesized
          ? automationRunCodedError(
              'agentExitedWithoutCompletion',
              'The agent exited without reporting completion.'
            )
          : { error: run.error }),
        ...(keepPane ? {} : { terminalSessionId: null, terminalPaneKey: null }),
        terminalPtyId: null
      })
    }
  })
}
