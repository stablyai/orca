import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunTurnEnded,
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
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
import { keptRunOutcome, observeRunSession, recordRunSession } from './runtime-run-session-state'
import { readTerminalSnapshot } from '../observation/run-terminal-snapshot'
import { automationRunChats, isChatRun, type RunChatSessions } from './automation-run-chats'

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

/** Close the run's pane; true only once its PTY stopped or, for a run with its result, a durable
 *  kill will stop it. Otherwise it stays tracked and the next sweep stops it again; an unfinished
 *  run's result stays its observer's until the exit is proven ('pending' while its kill is). */
async function closeRunPane(
  runtime: OrcaRuntimeService,
  handle: string,
  finished = true,
  stillWanted?: () => boolean
): Promise<boolean | 'pending'> {
  const close = await runtime.parts.tabClose.closeTerminal(
    handle,
    stillWanted ? { stillWanted } : {}
  )
  if (close.ptyStopVerdict === undefined) {
    return true
  }
  return close.pendingKillRecorded === true && (finished || 'pending')
}

export function createRuntimeRunTerminalRetention(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService,
  chatsOf: (findAutomation: (automationId: string) => Automation | undefined) => RunChatSessions = (
    findAutomation
  ) => automationRunChats(runtime, findAutomation, (id) => store.listAutomationRuns(id))
): RunTerminalRetention {
  const findAutomation = (automationId: string): Automation | undefined =>
    store.listAutomations().find((automation) => automation.id === automationId)
  const chats = chatsOf(findAutomation)
  // Without its PTY no timer runs again, even in a kept pane. A timer whose kill was pending at its
  // close keeps its reason.
  const closedRunSession = (run: AutomationRun) =>
    run.session && run.session.phase !== 'closed'
      ? {
          session: {
            phase: 'closed' as const,
            since: Date.now(),
            ...(run.session.closedReason ? { closedReason: run.session.closedReason } : {})
          }
        }
      : {}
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
  const storedStatus = (run: AutomationRun): AutomationRun['status'] | undefined =>
    store.listAutomationRuns(run.automationId).find(({ id }) => id === run.id)?.status
  // Shared workspaces must close run panes rather than accumulate sleeping tabs.
  const runOwnsWorkspace = (run: AutomationRun): boolean => {
    const provenance = run.workspaceId
      ? store.getWorktreeMeta(run.workspaceId)?.automationProvenance
      : undefined
    // Why: a client-origin label names another owner's run, never one of this host's.
    return provenance?.origin !== 'client' && provenance?.automationRunId === run.id
  }
  /** Sleep only the run's PTY, preserving other live terminals and the agent resume state; false
   *  if `stillWanted` fails under the sleep's lock or sleep fails. */
  const sleepRunPty = async (run: AutomationRun, stillWanted?: () => boolean): Promise<boolean> => {
    const ptyId = run.terminalPtyId
    if (!run.workspaceId || !ptyId) {
      return false
    }
    try {
      const worktree = `id:${run.workspaceId}`
      const sleep = await runtime.parts.stops.sleepTerminalsForWorktree(worktree, {
        soleLivePtyId: ptyId,
        stillWanted
      })
      if (sleep.livePtyIds.length === 0) {
        // A retry may find no live PTYs if an earlier sleep stopped the process before failing;
        // that is this sleep's close only while its guard still wants it.
        return stillWanted?.() !== false
      }
      if (sleep.stoppedPtyIds.includes(ptyId) && !sleep.remainingLivePtyIds?.includes(ptyId)) {
        return true
      }
      // Another live terminal keeps the workspace awake: only the run's own terminal sleeps.
      return (
        sleep.stoppedPtyIds.length === 0 &&
        sleep.livePtyIds.includes(ptyId) &&
        (await runtime.parts.stops.sleepTerminalBesideOthers(
          worktree,
          ptyId,
          stillWanted ?? (() => terminalClientUse(run) === 'unused' && !runPaneHoldsLiveWork(run))
        ))
      )
    } catch (error) {
      console.error('[automations] could not sleep a run workspace:', error)
      return false
    }
  }
  /** Preserve the resumable tab; false if sleep fails. */
  const sleepRunWorkspace = async (run: AutomationRun): Promise<boolean> => {
    if (!(await sleepRunPty(run))) {
      return false
    }
    // Preserve tab and pane keys for resuming the slept agent.
    await service.markDispatchResult({
      ...keptRunOutcome(run),
      terminalPtyId: null,
      ...closedRunSession(run)
    })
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
        : Boolean(
            run.terminalPtyId && runtime.parts.views.hasRawTerminalViewSubscriber(run.terminalPtyId)
          ),
    closeRunTab: async (run, reason, observed, beforeStop) => {
      if (isChatRun(run)) {
        await beforeStop()
        return (await chats.close(run, reason, observed)) && 'closed'
      }
      const handle = runOwnHandle(runtime, run)
      if (!handle) {
        return false
      }
      // The run history keeps the last screen once the terminal is gone; an unreadable screen still closes.
      const outputSnapshot = run.outputSnapshot
        ? null
        : await readTerminalSnapshot(runtime, handle).catch((error: unknown) => {
            console.warn(
              '[automations] could not save a run terminal screen before closing:',
              error
            )
            return null
          })
      // A person may have opened or typed in it while the snapshot was read or the sleep waited, a
      // reused run may have sent it a new prompt, or its observer may have recorded the result.
      const unchanged = (): boolean => {
        const current = observeRunSession(runtime, run)
        return (
          storedStatus(run) === run.status &&
          runOwnHandle(runtime, run) === handle &&
          !current.typedByUser &&
          current.phase === observed.phase &&
          current.since === observed.since &&
          !(
            run.terminalPtyId && runtime.parts.views.hasRawTerminalViewSubscriber(run.terminalPtyId)
          )
        )
      }
      if (!unchanged()) {
        return false
      }
      await beforeStop()
      // A completed run's own workspace sleeps, as retention always did, so its tab stays resumable;
      // recordRunSession clears its PTY with the closed session in one write.
      const outcome =
        automationRunTurnEnded(run) && runOwnsWorkspace(run)
          ? (await sleepRunPty(run, unchanged)) && ('slept' as const)
          : // Pane-scoped, so a person's split in the run's tab keeps running; the tab goes with its last pane.
            await closeRunPane(runtime, handle, isFinalAutomationRunStatus(run.status), unchanged)
      // Saved only once the close stands, so a kept session's screen stays out of run history. A
      // failed save loses this screen; holding the close on it would stall closing on a failing store.
      if (outcome && outputSnapshot) {
        await service
          .markDispatchResult({ ...keptRunOutcome(run), outputSnapshot })
          .catch((error: unknown) => {
            console.warn('[automations] could not save a closed run terminal screen:', error)
          })
      }
      return outcome === true ? 'closed' : outcome
    },
    recordRunSession: (run, session, closed, keepPane) =>
      recordRunSession(service, run, session, closed, keepPane),
    terminalClientUse,
    runTerminalAlive: (run) =>
      isChatRun(run) ? chats.open(run) : runOwnHandle(runtime, run) !== null,
    runPaneKept: (run) => !isChatRun(run) && runPaneKeepsRunPty(runtime.parts.sessions, run),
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
      return (await closeRunPane(runtime, handle)) === true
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
        yieldsToFinal: true,
        status: unfinished ? 'dispatch_failed' : run.status,
        error: unfinished
          ? (run.error ?? 'The agent exited without reporting completion.')
          : run.error,
        ...(keepPane ? {} : { terminalSessionId: null, terminalPaneKey: null }),
        terminalPtyId: null,
        ...closedRunSession(run)
      })
    }
  })
}
