import type { ExactWorkerProviderSession } from '#shared/orchestration/workers/orchestration-worker-output'
import {
  INTERRUPT_UNAVAILABLE,
  type SendInterruptStatus
} from '#shared/rpc-contract/orchestration/orchestration-params'
import {
  readSharedWorkerFallbackEntries,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalModelWait } from '../../../agent-hooks/server/turns/terminal-model-waits'
import type { ActiveWorkspaceContextResolver } from '../../terminal/wait/active-workspace-context'
import type { ActiveWorkspaceContext } from '../../terminal/wait/active-worktree-context-fallback'
import {
  openChatInTurn,
  terminalPhaseInTurn
} from '../terminal-authority/release/worker-auto-release-activity'
import type { WorkerTerminalResourceRow } from '../terminal-authority/release/worker-terminal-ownership'
import { resolveStructuredWorkerIdentity } from '../terminal-authority/structured-sessions/structured-worker-authority'
import type { AgentWorkers, AgentWorkersDeps } from './agent-workers-contract'
import { createAgentWorkersControls } from './agent-workers-controls'
import type { WorkerAgentLaunchers } from './launch/worker-agent-launchers'
import type { TerminalExitFacts } from './lifecycle/external-worker-terminal-exit'
import { disposeStrandedWorkerMailMonitor } from './reports/unread-worker-mail-bounce'
import type { UnconfirmedStartDelivery } from './turn-stops/unconfirmed-start-evidence'

export class AgentWorkersPart implements AgentWorkers {
  readonly workerTurnStopReportDeps: AgentWorkers['workerTurnStopReportDeps']
  readonly chatWorkerModelWait: AgentWorkers['chatWorkerModelWait']
  readonly unconfirmedWorkerStarts: AgentWorkers['unconfirmedWorkerStarts']
  readonly workerExitProof: AgentWorkers['workerExitProof']
  readonly setupTerminals: AgentWorkers['setupTerminals']
  readonly workerAutoReleaseActivity: AgentWorkers['workerAutoReleaseActivity']
  readonly workerStopInput: AgentWorkers['workerStopInput']
  readonly terminalWorkerApprovals: AgentWorkers['terminalWorkerApprovals']
  readonly terminalWorkerTurnStops: AgentWorkers['terminalWorkerTurnStops']
  readonly activeWorkspaceContext: ActiveWorkspaceContextResolver

  private readonly controls: ReturnType<typeof createAgentWorkersControls>
  /** The line each running setup script prints when it is done. */
  private readonly setupCompletionTokenByPtyId = new Map<string, string>()

  constructor(private readonly deps: AgentWorkersDeps) {
    const controls = createAgentWorkersControls(deps, this.setupCompletionTokenByPtyId)
    this.controls = controls
    this.workerTurnStopReportDeps = controls.reportDeps
    this.chatWorkerModelWait = controls.chatModelWait
    this.unconfirmedWorkerStarts = controls.unconfirmedStarts
    this.workerExitProof = controls.exitProof
    this.setupTerminals = controls.setupTerminals
    this.workerAutoReleaseActivity = controls.autoReleaseActivity
    this.workerStopInput = controls.stopInput
    this.terminalWorkerApprovals = controls.approvals
    this.terminalWorkerTurnStops = controls.turnStops
    this.activeWorkspaceContext = controls.activeWorkspaceContext
  }

  // Launching

  resolveOrchestrationAgentLauncher(
    ...args: Parameters<WorkerAgentLaunchers['resolve']>
  ): ReturnType<WorkerAgentLaunchers['resolve']> {
    return this.controls.launchers.resolve(...args)
  }

  resolveOrchestrationAgentLauncherForTarget(
    ...args: Parameters<WorkerAgentLaunchers['resolveForTarget']>
  ): ReturnType<WorkerAgentLaunchers['resolveForTarget']> {
    return this.controls.launchers.resolveForTarget(...args)
  }

  probeOrchestrationOpenCodeModelLaunchSupport(
    ...args: Parameters<WorkerAgentLaunchers['probeOpenCodeModelSupport']>
  ): Promise<boolean> {
    return this.controls.launchers.probeOpenCodeModelSupport(...args)
  }

  startsOrchestrationAgentOnNativeHost(
    ...args: Parameters<WorkerAgentLaunchers['startsOnNativeHost']>
  ): Promise<boolean> {
    return this.controls.launchers.startsOnNativeHost(...args)
  }

  validateOrchestrationAgentLauncher(
    ...args: Parameters<WorkerAgentLaunchers['assertEnabled']>
  ): void {
    this.controls.launchers.assertEnabled(...args)
  }

  resolveActiveWorktreeContext(): Promise<ActiveWorkspaceContext | null> {
    return this.activeWorkspaceContext.resolve()
  }

  /** The host's shared worker fallback list, which workers started without `--fallback-agent`
   *  use; never the bot-chat list once the worker list is saved. */
  getSharedFallbackAgents(): FallbackAgentEntry[] {
    return readSharedWorkerFallbackEntries(this.deps.host.store?.getSettings?.())
  }

  // Setup terminals

  expectSetupCompletion(ptyId: string, token: string): void {
    this.setupCompletionTokenByPtyId.set(ptyId, token)
  }

  forgetSetupCompletion(ptyId: string): void {
    this.setupCompletionTokenByPtyId.delete(ptyId)
  }

  isSetupTerminalRunning(handle: string): boolean {
    return this.setupTerminals.isRunning(handle)
  }

  // Turns that wait or stop

  observeWorkerModelWait(paneKey: string, wait: TerminalModelWait): Promise<boolean> {
    return this.controls.terminalModelWait.observe(paneKey, wait)
  }

  disposeChatWorkerModelWaits(): void {
    this.chatWorkerModelWait.dispose()
  }

  releaseUsageLimitStalls(): void {
    this.workerTurnStopReportDeps.usageLimitStall?.dispose()
    disposeStrandedWorkerMailMonitor(this.deps.host.key)
  }

  reportUnconfirmedWorkerStart(
    dispatchId: string,
    delivery?: UnconfirmedStartDelivery
  ): Promise<void> {
    return this.unconfirmedWorkerStarts.report(dispatchId, delivery)
  }

  hasOpenApproval(paneKey?: string): boolean {
    return this.terminalWorkerApprovals.hasOpenApproval(paneKey)
  }

  /** Stops the turn mail interrupted. Armed before the nudge, so the pointer waits for the stopped turn. */
  interruptTerminalWorkerAndNudge(
    send: { addressed: string; mailbox: string; takenByWaiter: boolean },
    nudge: () => void
  ): SendInterruptStatus {
    const { input, agents } = this.deps
    const stop = send.takenByWaiter ? null : input.tryArmTerminalTurnStop(send)
    nudge()
    if (!stop) {
      return INTERRUPT_UNAVAILABLE
    }
    void input
      .pressTerminalTurnStop(stop)
      .catch(() =>
        stop.lease.release(agents.getPaneTerminalAgent(stop.target.ptyId) === 'antigravity')
      )
    return 'stop requested'
  }

  /** Whether a worker's agent is in a turn now, working or waiting on the user; an automatic close never takes one. */
  isWorkerAgentInTurn(
    resource: Pick<WorkerTerminalResourceRow, 'pane_key' | 'terminal_handle'>
  ): boolean {
    const chat = resolveStructuredWorkerIdentity(
      resource.terminal_handle,
      this.deps.orchestration.openedDb
    )
    if (chat) {
      return openChatInTurn(chat.sessionId)
    }
    const paneKey = resource.pane_key
    return (
      paneKey !== null && terminalPhaseInTurn(this.deps.agents.agentTransitions.phaseOf(paneKey))
    )
  }

  getExactWorkerProviderSession(
    handle: string,
    observedAfter: number
  ): ExactWorkerProviderSession | null {
    return this.controls.providerSession.getExact(handle, observedAfter)
  }

  // Workers that ended

  failActiveDispatchOnExit(
    handle: string,
    paneKey: string | null,
    cause: TerminalExitCause,
    lastOutput?: string,
    options?: TerminalExitFacts
  ): void {
    this.controls.exits.terminalExited(handle, paneKey, cause, lastOutput, options)
  }

  settleLostAgentSession(ptyId: string): void {
    const error = 'Codex lost its app-server and could not reconnect; relaunch Codex to continue'
    this.controls.exits.agentEnded(ptyId, {
      error,
      options: { workerStage: 'agent_session_lost' },
      gone: { reason: 'lost', cause: `${error}; its terminal is still open for inspection` }
    })
  }

  observeWorkerAgentExit(paneKey: string): void {
    this.controls.agentExits.observe(paneKey)
  }

  onPtyStopSettled(ptyId: string, stopped: boolean): void {
    this.deps.agents.openCodeRunLifetime.onStopSettled(ptyId, stopped)
    this.deps.output.commandCodeCompletion.onStopSettled(ptyId, stopped)
    this.controls.agentExits.stopSettled(ptyId, stopped)
  }

  clearDeferredWorkerAgentExit(ptyId: string): void {
    this.controls.agentExits.forgetDeferred(ptyId)
  }

  recheckHookAgentPresenceForPty(
    ptyId: string,
    exitedSince?: number,
    paneKeys?: Iterable<string>
  ): Promise<'live' | 'unverifiable' | 'exited' | null> {
    return this.controls.exitConfirmation.readHookPresence(ptyId, exitedSince, paneKeys)
  }

  confirmPtyAgentExit(ptyId: string, recoverCompletedHook?: boolean): void {
    this.controls.exitConfirmation.confirm(ptyId, recoverCompletedHook)
  }

  // Workers lost across a restart

  failLostRestartWorker(dispatchId: string): void {
    const { orchestration, recovery } = this.deps
    const dispatch = orchestration
      .getExistingOrchestrationDb()
      ?.dispatches.getDispatchContextById(dispatchId)
    const incarnation = dispatch?.process_incarnation ?? ''
    const failed = recovery().legacyWorkerRecoveryPersistence.reconcileMissing(
      {
        dispatchId,
        terminalHandle: dispatch?.assignee_handle ?? '',
        ptyId: incarnation.slice(0, Math.max(0, incarnation.lastIndexOf(':')))
      },
      recovery().lostWorkerReport
    )
    // A failed close re-enters the sweep: its claim is spent, so the sweep's own retry owns it.
    if (!failed) {
      void recovery()
        .reconcileLegacyWorkerTerminals()
        .catch(() => undefined)
    }
  }

  stopLegacyWorkerTerminalRecovery(): Promise<void> {
    return this.deps.recovery().legacyWorkerRecovery.stop()
  }
}
