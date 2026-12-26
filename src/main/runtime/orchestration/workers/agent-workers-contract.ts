import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { AgentUsageLimits } from '../../agent-session/agent-usage-limits-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { Late } from '../../parts/late'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { AgentProcessIdentity } from '../../../../shared/agent-status/process/agent-process-presence'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../../terminal/output/headless-screens-contract'
import type { PtyOutputIngestion } from '../../terminal/output/pty-output-ingestion-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalQueries } from '../../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { WorkerStopInputQueue } from '../../terminal/stop/worker-stop-input-queue'
import type { SetupTerminalCompletion } from '../../terminal/wait/setup-terminal-completion'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { AgentMail } from '../mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../runtime-orchestration-contract'
import type { WorkerAutoReleaseActivity } from '../terminal-authority/release/worker-auto-release-activity'
import type { WorkerTerminalProcessExitProof } from '../terminal-authority/release/worker-terminal-process-exit-proof'
import type { TerminalWorkerApprovals } from './approvals/terminal-worker-approvals'
import type { TerminalExitFacts } from './lifecycle/external-worker-terminal-exit'
import type { ChatWorkerModelWait } from './turn-stops/chat-worker-model-wait'
import type { TerminalWorkerTurnStops } from './turn-stops/terminal-worker-turn-stops'
import type { UnconfirmedStartDelivery } from './turn-stops/unconfirmed-start-evidence'
import type { UnconfirmedWorkerStartReporter } from './turn-stops/unconfirmed-worker-start-reporter'
import type { WorkerTurnStopReportDeps } from './turn-stops/worker-turn-stop-report'
import type { WorkerRecovery } from './worker-recovery-contract'

/** Worker approvals, exits, turn stops and release. */
export type AgentWorkers = {
  readonly workerTurnStopReportDeps: WorkerTurnStopReportDeps
  readonly chatWorkerModelWait: ChatWorkerModelWait
  readonly unconfirmedWorkerStarts: UnconfirmedWorkerStartReporter
  readonly workerExitProof: WorkerTerminalProcessExitProof
  readonly setupTerminals: SetupTerminalCompletion
  readonly workerAutoReleaseActivity: WorkerAutoReleaseActivity
  readonly workerStopInput: WorkerStopInputQueue
  /** Terminal workers' waiting permission prompts, answerable by their coordinator. */
  readonly terminalWorkerApprovals: TerminalWorkerApprovals
  readonly terminalWorkerTurnStops: TerminalWorkerTurnStops

  expectSetupCompletion(ptyId: string, token: string): void
  forgetSetupCompletion(ptyId: string): void
  /** A reset removed the escalations held workers' reminders keep: none is owed any more. */
  releaseUsageLimitStalls(): void
  disposeChatWorkerModelWaits(): void
  reportUnconfirmedWorkerStart(
    dispatchId: string,
    delivery?: UnconfirmedStartDelivery
  ): Promise<void>
  failLostRestartWorker(dispatchId: string): void
  onPtyStopSettled(ptyId: string, stopped: boolean): void
  clearDeferredWorkerAgentExit(ptyId: string): void
  /** Observe exits here, so a Dispatch settles without waiting for coordinator polling. */
  failActiveDispatchOnExit(
    handle: string,
    paneKey: string | null,
    cause: TerminalExitCause,
    lastOutput?: string,
    options?: TerminalExitFacts
  ): void
  /** Codex outlives a failed reconnect, so no PTY exit will ever settle its dispatch (#24791). */
  settleLostAgentSession(ptyId: string): void
  observeWorkerAgentExit(paneKey: string, endedProcess?: AgentProcessIdentity): void
  recheckHookAgentPresenceForPty(
    ptyId: string,
    exitedSince?: number,
    paneKeys?: Iterable<string>
  ): Promise<'live' | 'unverifiable' | 'exited' | null>
  confirmPtyAgentExit(ptyId: string, recoverCompletedHook?: boolean): void
  hasOpenApproval(paneKey?: string): boolean
}

export type AgentWorkersDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  input: TerminalInput
  mail: AgentMail
  tabs: SessionTabLists
  queries: TerminalQueries

  recovery: Late<
    WorkerRecovery,
    | 'legacyWorkerRecovery'
    | 'legacyWorkerRecoveryPersistence'
    | 'lostWorkerReport'
    | 'reconcileLegacyWorkerTerminals'
    | 'terminalWorkerRestartResume'
  >
  usageLimits: Late<AgentUsageLimits, 'terminalUsageLimit'>
  ingestion: Late<PtyOutputIngestion, 'applyTrackedPtyTitle' | 'clearAgentTitleAtShell'>
  restarts: Pick<PaneRestarts, 'beginAgentExit'>
}

/** What the runtime service offers its callers from here. */
export const AGENT_WORKERS_API = [
  'activeWorkspaceContext',
  'disposeChatWorkerModelWaits',
  'getExactWorkerProviderSession',
  'interruptTerminalWorkerAndNudge',
  'isSetupTerminalRunning',
  'isWorkerAgentInTurn',
  'observeWorkerAgentExit',
  'observeWorkerModelWait',
  'probeOrchestrationOpenCodeModelLaunchSupport',
  'releaseUsageLimitStalls',
  'reportUnconfirmedWorkerStart',
  'resolveActiveWorktreeContext',
  'resolveOrchestrationAgentLauncher',
  'resolveOrchestrationAgentLauncherForTarget',
  'startsOrchestrationAgentOnNativeHost',
  'stopLegacyWorkerTerminalRecovery',
  'terminalWorkerApprovals',
  'terminalWorkerTurnStops',
  'validateOrchestrationAgentLauncher',
  'workerStopInput'
] as const
