import type { TerminalSwitchFailure } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload,
  MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { ComputerAwakeStatus } from '../../../shared/app-lifecycle/computer-awake-mode'
import type { AgentListVerdictUpdate } from '../../../shared/agent-status/presentation/agent-list-status'

export type AgentStatusApi = {
  /** Listen for agent status updates forwarded from native hook receivers. */
  onSwitchFailure?: (callback: (failure: TerminalSwitchFailure) => void) => () => void
  onSet: (callback: (data: AgentStatusIpcPayload) => void) => () => void
  /** Listen for main-process cleanup that evicted cached hook status. */
  onClear: (callback: (data: AgentStatusClearIpcPayload) => void) => () => void
  /** Read after hydration so startup hook replays can attach to restored tabs. */
  getSnapshot: (paneKeys?: readonly string[]) => Promise<AgentStatusIpcPayload[]>
  inferInterrupt: (request: AgentInterruptInferenceRequest) => Promise<boolean>
  /** The CLI emits no answer hook, so the renderer reports the submit keystroke. */
  inferQuestionAnswered: (request: AgentQuestionAnsweredInferenceRequest) => Promise<boolean>
  /** Without host process verification, retain the existing silence-based cleanup. */
  hasVerifiableAgentProcess?: (paneKey: string) => Promise<boolean>
  /** Listen for PTYs on a legacy numeric pane key that have registry-backed UUID pane proof. */
  onMigrationUnsupported: (callback: (entry: MigrationUnsupportedPtyEntry) => void) => () => void
  onMigrationUnsupportedClear: (callback: (data: { ptyId: string }) => void) => () => void
  onLegacyWorkerTerminalRecovery: (
    callback: (data: {
      paneKey: string
      resolution: 'adopted' | 'exited' | 'rolled_back'
      ptyId?: string
    }) => void
  ) => () => void
  /** A terminal worker's restart resume now waits on a person beside the cut chats. */
  onRestartOffersChanged?: (callback: () => void) => () => void
  /** Whether a terminal worker's restart resume waits on a person now. */
  hasRestartOffers?: () => Promise<boolean>
  getMigrationUnsupportedSnapshot: () => Promise<MigrationUnsupportedPtyEntry[]>
  /** Drop a paneKey from the main-process hook cache and on-disk last-status file. Fire-and-forget. */
  drop: (paneKey: string) => void
  /** Proven process exit also clears per-pane caches that a user dismissal retains. */
  reconcileEndedProcess: (paneKey: string) => void
  /** Drop every cached hook status under one terminal tab prefix. Fire-and-forget. */
  dropByTabPrefix: (tabId: string) => void
  /** Permanently retire one pane's hook authority while siblings stay live. */
  retirePaneAuthority: (paneKey: string, retirementId?: string) => void
  /** Lift one pane's retirement fence when a live PTY re-attaches to it. Closed tabs stay retired. */
  restorePaneAuthority: (paneKey: string) => void
  transferPaneAuthority: (args: { fromPaneKey: string; toPaneKey: string; ptyId?: string }) => void
  /** The Agents list's verdicts or their changes, for worktree.ps to show paired clients. Fire-and-forget. */
  publishListVerdicts?: (update: AgentListVerdictUpdate | null) => void
  /** Emitted when a new desktop backend incarnation becomes ready so the renderer re-pulls status. */
  onBackendReady?: (callback: (incarnation: string) => void) => () => void
}

export type AgentAwakeApi = {
  getStatus: () => Promise<ComputerAwakeStatus>
  /** True where staying awake keeps the screen on whatever `keepScreenOn` says (Modern Standby). */
  needsScreenOn: () => Promise<boolean>
  onChanged: (callback: (status: ComputerAwakeStatus) => void) => () => void
}
