import type { threadMessageIdentity } from '#shared/notifications/thread-snooze'
import type {
  ParsedAgentStatusPayload,
  TurnEndDisposition
} from '#shared/agent-status/contracts/agent-status-types'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { RecognizedAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalProcessInspection as RuntimeTerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

export type AgentCompletionStatusSnapshot = ParsedAgentStatusPayload & {
  programStatus?: ProgramStatusFacet | null
  stateStartedAt?: number
  /** The host's stamp for the turn end this `done` reports; restatements keep it. */
  turnEndedAt?: number
  /** How the host identified that end (`TurnEndDisposition`). */
  turnEndDisposition?: TurnEndDisposition
  /** Renderer-local boundary used only to reject a delayed cross-host completion. */
  localStateStartedAt?: number
  /** A local terminal title can still describe the previous turn when the host reports this one. */
  hostMessage?: ReturnType<typeof threadMessageIdentity> & { provider?: string }
}

export type AgentCompletionDispatchMeta = {
  source: 'hook' | 'title' | 'process-exit'
  quietedHookDone: boolean
  terminalIdleConfirmed?: boolean
  agentStatus?: AgentCompletionStatusSnapshot
}

type AgentAttentionDispatchMeta = {
  source: 'hook'
  agentStatus: AgentCompletionStatusSnapshot
}

export type HookDispatchKind = 'completion' | 'attention'
/** Why a pane could not announce a hook event: re-arming after a reset, gone, or no agent seen. */
export type HookDispatchRefusal = 'fresh-working' | 'not-live' | 'no-agent-evidence'

export type AgentCompletionCoordinatorOptions = {
  paneKey: string
  statusLane?: 'hook' | 'pty'
  getPtyId: () => string | null
  /** Remote authorities are event-triggered only; no periodic process polls. */
  isRemotePtyId?: (ptyId: string) => boolean
  getExpectedIncarnationId?: () => string | null
  inspectProcess: (
    ptyId: string,
    options?: { expectedIncarnationId?: string; steadyState?: boolean; jobMembershipOnly?: boolean }
  ) => Promise<RuntimeTerminalProcessInspection>
  /** Rechecks a local exit candidate without trusting the inspection's cached process name. */
  confirmForegroundProcess?: (ptyId: string) => Promise<string | null>
  dispatchCompletion: (title: string, meta?: AgentCompletionDispatchMeta) => void
  dispatchAttention?: (title: string, meta: AgentAttentionDispatchMeta) => void
  dispatchHookLifecycle?: (payload: AgentCompletionStatusSnapshot) => void
  readCurrentAgentStatus?: () => AgentCompletionStatusSnapshot | undefined
  subscribeCurrentAgentStatus?: (onChange: () => void) => () => void
  shouldSuppressProcessReplacementCompletion?: (
    exited: RecognizedAgentProcess,
    replacement: RecognizedAgentProcess
  ) => boolean
  shouldSuppressConfirmedProcessExitCompletion?: (exited: RecognizedAgentProcess) => boolean
  /** Fired once per confirmed exit (settled local absence, or the host's `exited` verdict). */
  onForegroundAgentExited?: (exited: RecognizedAgentProcess) => void
  isLive: () => boolean
  /** Identified ends belong to hooks; ambiguous ends retain title-lane authority; null means no hook ownership. */
  titleTurnEndEvidence?: (
    title: string | null,
    foregroundAgent: RecognizedAgentProcess['agent'] | null
  ) => 'identified' | 'ambiguous' | null
  /** An idle edge whose turn end the hook lane announces still ends this output burst. */
  onHookOwnedTitleIdle?: () => void
  /** Whether a hook snapshot's end is hook-owned on this pane (else main's behavior exactly). */
  usesHookTurnEnds?: (snapshot: AgentCompletionStatusSnapshot) => boolean
  shouldPollProcessCadence?: () => boolean
  // Disable idle polling only after consuming host inventory evidence and distinguishing absent evidence from older hosts that cannot publish it.
  shouldPollNoEvidenceProcessCadence?: () => boolean
  // Relax costly no-evidence scans (Windows or remote host reads); output/title/hooks re-arm hot cadence.
  isProcessInspectionCostly?: () => boolean
  /** False when this pane does not consume host facts, so a host-watched exit could never reach it. */
  receivesForegroundExitNotices?: () => boolean
  /** A hook turn end or needs-input this pane could not announce, and why. */
  onHookDispatchRefused?: (kind: HookDispatchKind, reason: HookDispatchRefusal) => void
  /** Final-completion notification mode defers stamped-tail completions while background subtasks keep the pane working. */
  suppressIntermediateSubtaskCompletion?: () => boolean
}

export type AgentCompletionCoordinator = {
  observeTitle: (title: string) => void
  observeClassifiedTitleCompletion: (title: string) => void
  observeTitleWorking: () => void
  observeOutputActivity: () => void
  /** Main dropped output for this hidden pane; it reports again at most once per notice window. */
  observeHiddenOutputActivity: () => void
  /** The host saw the foreground process exit or an agent appear; read the foreground as after output. */
  observeForegroundChange: () => void
  /** Accepted input can start a command that prints nothing (`read -s -n1; run-agent`); read as after output. */
  observeInputActivity: () => void
  observeHookStatus: (payload: AgentCompletionStatusSnapshot) => void
  seedHookStatus: (payload: AgentCompletionStatusSnapshot) => void
  startProcessTracking: () => void
  /** Another reader saw this agent in the foreground; lets the monitor confirm its exit. */
  observeForegroundAgentProcess: (process: RecognizedAgentProcess) => void
  hasPendingHookDoneCompletion: () => boolean
  /** Whether a turn end observed now could be announced (live, with agent evidence, not re-arming). */
  canAnnounceCompletion: () => boolean
  /** The host attested a turn end or needs-input this window saw only on a wake: an agent ran. */
  establishHostAttestedAgentEvidence: () => void
  resetCompletionState: (options?: { requireFreshWorking?: boolean }) => void
  dispose: () => void
}
