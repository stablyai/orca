import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../shared/orchestration/orchestration-timing-budgets'
import type { OrcaRuntimeService } from '../orca-runtime'
import {
  TerminalWorkerRestartResume,
  type TerminalWorkerRestartResumeDeps,
  type WorkerAccountSwitchChange,
  type WorkerAccountSwitchOutcome
} from '../orchestration/workers/restart-resume/terminal-worker-restart-resume'
import { awaitHomeAnswer } from '../orchestration/workers/restart-resume/restart-home-answer'
import { workerFleetOn } from '../orchestration/federation/worker-fleet-switch'
import { TerminalWorkerRestartOffers } from '../orchestration/workers/restart-resume/terminal-worker-restart-offers'
import { reconsiderRestAfterWait } from '../orchestration/workers/turn-stops/worker-presence-report'
import {
  paneConversation,
  paneLiveSessions
} from '../orchestration/workers/restart-resume/pane-runs-conversation'
import { RuntimeOrcadMigrationImport } from '../hosts/migration/runtime-orcad-migration-import'
import { RuntimeClientScrollback } from '../terminal/output/runtime-client-scrollback'
import { RuntimeWslMoveTerminalFacts } from '../workspaces/metadata/runtime-wsl-move-terminal-facts'
import { OrcaRuntimeWithWindowlessTerminalActivity } from '../sidebar-inputs/temporal/orca-runtime-windowless-terminal-activity'

type RestartResumeRuntime = Pick<
  OrcaRuntimeService,
  | 'resumeAgentSessionInWorkspace'
  | 'getOrchestrationDispatchAuthority'
  | 'getTerminalPaneKey'
  | 'getTerminalProcessIncarnation'
  | 'getTerminalHandleForPaneKey'
  | 'getAgentStatusRowsForPane'
  | 'waitForTerminal'
  | 'waitForFreshWorkerComposer'
  | 'sendTerminalAgentPrompt'
  | 'sendTerminal'
  | 'getExistingOrchestrationDb'
  | 'subscribeAgentProviderSessionChangesFn'
  | 'closeTerminal'
>

/** How long a restart continue prompt has to start the resumed agent's turn. */
const RESTART_CONTINUE_OBSERVE_MS = 15_000

export function unrefTimer(run: () => void, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** Like a start's brief, the continue prompt's Enter is held while it would answer a dialog or
 *  submit someone's typing. */
export async function sendRestartContinuePrompt(
  runtime: Pick<OrcaRuntimeService, 'sendTerminalAgentPrompt'>,
  handle: string,
  prompt: string,
  requestId: string,
  expectedBinding?: { ptyId: string; processIncarnation: string }
): ReturnType<TerminalWorkerRestartResumeDeps['sendPrompt']> {
  const sent = await runtime.sendTerminalAgentPrompt(handle, prompt, {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: RESTART_CONTINUE_OBSERVE_MS,
    requestId,
    expectedBinding,
    withholdSubmitOnDialog: true
  })
  const submit = sent.prompt?.submit
  if (submit && 'withheldFor' in submit) {
    return { withheldFor: submit.withheldFor }
  }
  // Only a provider that reports turns can prove a dropped prompt.
  return sent.prompt?.observation !== 'supported' || sent.prompt.stages.includes('turn_started')
}

const AGENT_STOP_WAIT_MS = 15_000

/** Ends the agent in a worker's terminal (two interrupts end an idle agent CLI): proven only when its
 *  pane reported a live conversation before and none after, so a resume never shares one with it. */
async function stopWorkerAgent(runtime: RestartResumeRuntime, handle: string): Promise<boolean> {
  const paneKey = runtime.getTerminalPaneKey(handle)
  // Proof needs a pane that reported its live conversation before; without it nothing is proven.
  if (!paneKey || paneLiveSessions(runtime, paneKey).length === 0) {
    return false
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await runtime.sendTerminal(handle, { interrupt: true }, { inputKind: 'orchestration' })
  }
  const deadline = Date.now() + AGENT_STOP_WAIT_MS
  while (paneLiveSessions(runtime, paneKey).length > 0) {
    if (Date.now() > deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return true
}

/** A resumed worker comes back the way a follow-up reopens a closed one, in its own conversation. */
function createTerminalWorkerRestartResume(
  runtime: RestartResumeRuntime,
  owners: Pick<
    TerminalWorkerRestartResumeDeps,
    | 'resumeWorkOnRestart'
    | 'reportResting'
    | 'reportContinueWithheld'
    | 'decideHeldRest'
    | 'offersChanged'
  >,
  /** The worker fleet's switch: off, a peer Run's work resumes without waiting for its home. */
  fleetOn: () => boolean
): TerminalWorkerRestartResume {
  const resume = new TerminalWorkerRestartResume({
    ...owners,
    homeAnswer: (dispatchId) => {
      if (!fleetOn()) {
        return null
      }
      const db = runtime.getExistingOrchestrationDb()
      return db ? awaitHomeAnswer({ getOrchestrationDb: () => db }, dispatchId) : null
    },
    getDb: () => runtime.getExistingOrchestrationDb(),
    closeTerminal: (handle) => runtime.closeTerminal(handle),
    setTimer: unrefTimer,
    reopen: async (worktreeId, session, mutationId, dispatchId, switchTo) => {
      const { reopenWorkerTerminal } =
        await import('../rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement')
      const { withDispatchAccount } =
        await import('../orchestration/worker-accounts/worker-account-dispatch-env')
      const db = runtime.getExistingOrchestrationDb()
      const resumed = await withDispatchAccount(db, dispatchId, session, switchTo)
      return reopenWorkerTerminal(runtime, worktreeId, resumed, mutationId)
    },
    stopAgent: (handle) => stopWorkerAgent(runtime, handle),
    terminalAuthority: (handle) => {
      const authority = runtime.getOrchestrationDispatchAuthority(handle)
      const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey(handle)
      const processIncarnation =
        authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation(handle)
      return paneKey && processIncarnation
        ? {
            paneKey,
            processIncarnation,
            ...(authority?.hostScope ? { hostScope: JSON.stringify(authority.hostScope) } : {})
          }
        : null
    },
    handleForPane: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    paneConversation: (paneKey, sessionId) => paneConversation(runtime, paneKey, sessionId),
    paneSessions: (paneKey) => paneLiveSessions(runtime, paneKey),
    // A resumed agent is a fresh launch: its composer must be up, or it drops the prompt.
    waitForAgentReady: async (handle, agent) => {
      const { waitForWorkerAgentReady } =
        await import('../terminal/wait/launched-agent-composer-readiness')
      return waitForWorkerAgentReady(runtime, handle, {
        agent,
        reusesTerminal: false,
        timeoutMs: ORCHESTRATION_READINESS_TIMEOUT_MS
      }).then(
        (wait) => wait.satisfied,
        () => false
      )
    },
    sendPrompt: (handle, prompt, requestId) =>
      sendRestartContinuePrompt(runtime, handle, prompt, requestId)
  })
  // A pane started again in place is bound once its resumed agent reports its conversation there.
  runtime.subscribeAgentProviderSessionChangesFn?.((sessions) => resume.observePaneAgents(sessions))
  return resume
}

/** `orca serve` on a worker host: resume orchestration workers a restart cut, without an offer. */
export const RESUME_WORK_ON_RESTART_ENV = 'ORCA_RESUME_WORK_ON_RESTART'

/** Holds what moves work across hosts and restarts, built once every terminal and launch method it uses exists. */
export abstract class OrcaRuntimeWithTerminalWorkerRestartResume extends OrcaRuntimeWithWindowlessTerminalActivity {
  readonly clientScrollback = new RuntimeClientScrollback({
    getStore: () => this.store,
    resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector),
    getWorkspaceSession: (worktreeId) => this.workspaceSessions.get(worktreeId)
  })

  readonly wslMoveTerminals = new RuntimeWslMoveTerminalFacts({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneKeyOf: (pty) => this.paneOfPty(pty).paneKey,
    getResolvedWorktrees: () => this.getResolvedWorktreeMap(),
    refreshPtyRecords: (worktrees, deadline) =>
      this.refreshPtyWorktreeRecordsFromController(worktrees, null, deadline),
    // Local only: a same-id SSH twin's terminals are another host's.
    getLiveLocalPtyIds: (workspaceId) =>
      this.getLivePtyIdsForWorktree(workspaceId, 'every', undefined, { resolvedConnectionId: null })
  })

  readonly orcadMigration = new RuntimeOrcadMigrationImport({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    catalogCommitted: () => {
      this.invalidateResolvedWorktreeCache()
      this.notifyReposChanged()
    },
    // Migrated history belongs here; same-id SSH twins never write it.
    hasLiveShells: (worktreeId) =>
      this.getLivePtyIdsForWorktree(worktreeId, 'every', undefined, { resolvedConnectionId: null })
        .size > 0,
    canListProcesses: () => Boolean(this.ptyController?.listProcesses),
    refreshTerminalInventory: async () =>
      this.refreshPtyWorktreeRecordsWithControllerInventory([
        ...(await this.getResolvedWorktreeMap()).values()
      ])
  })

  private offersNoticeQueued = false
  protected readonly terminalWorkerRestartResume = createTerminalWorkerRestartResume(
    this,
    {
      // A headless worker host has no one to accept an offer: its operator turns resume on by env.
      resumeWorkOnRestart: () =>
        this.store?.getSettings?.()?.nativeChatResumeWorkOnRestart === true ||
        process.env[RESUME_WORK_ON_RESTART_ENV] === '1',
      reportResting: (paneKey) => this.terminalWorkerTurnStops.reportRestingPane(paneKey, true),
      reportContinueWithheld: (dispatchId, handle, hold) =>
        this.unconfirmedWorkerStarts.reportWithheldContinue(dispatchId, handle, hold),
      decideHeldRest: (dispatchId) =>
        reconsiderRestAfterWait(`dispatch:${dispatchId}`, this.workerTurnStopReportDeps),
      // One notice per sweep, however many workers it offered.
      offersChanged: () => {
        if (!this.offersNoticeQueued) {
          this.offersNoticeQueued = true
          queueMicrotask(() => {
            this.offersNoticeQueued = false
            this.notifier?.restartOffersChanged?.()
          })
        }
      }
    },
    () => workerFleetOn(() => this.store?.getSettings?.())
  )
  // A graph sync places a restarted pane's new process: its resumed agent may have reported already.
  protected readonly recheckAfterGraphSync = this.graphSyncCallbacks.push(() =>
    this.terminalWorkerRestartResume.recheckHeldPanes()
  )
  /** Offered terminal workers, shown and acted on beside the cut chats' restart offers. */
  readonly terminalWorkerRestartOffers = new TerminalWorkerRestartOffers({
    getDb: () => this.getExistingOrchestrationDb(),
    resume: this.terminalWorkerRestartResume,
    failLost: (dispatchId) => this.failLostRestartWorker(dispatchId)
  })

  /** Its coordinator moves this resting worker to another account: it resumes there and goes on once. */
  resumeWorkerOnSwitchedAccount(
    dispatchId: string,
    change: WorkerAccountSwitchChange
  ): Promise<WorkerAccountSwitchOutcome> {
    return this.terminalWorkerRestartResume.resumeOnSwitchedAccount(dispatchId, change, () =>
      this.failLostRestartWorker(dispatchId)
    )
  }

  override onPtyExit(
    ...args: Parameters<OrcaRuntimeWithWindowlessTerminalActivity['onPtyExit']>
  ): ReturnType<OrcaRuntimeWithWindowlessTerminalActivity['onPtyExit']> {
    // Read first: the exit may prune the PTY's record.
    const worktreeId = this.ptysById.get(args[0])?.worktreeId
    const result = super.onPtyExit(...args)
    if (worktreeId) {
      this.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    return result
  }
}
