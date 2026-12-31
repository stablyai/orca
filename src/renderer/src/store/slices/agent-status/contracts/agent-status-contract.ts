import type { CustomCliAgentRowInput } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import type { AppState } from '../../../types'
import type {
  AgentStatusEntry,
  AgentStatusOrchestrationContext,
  AgentType,
  ParsedAgentStatusPayload,
  TurnEndDisposition
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusObservation } from '../../../../../../shared/agent-status/contracts/agent-status-observation'
import type { ProgramStatusFacet } from '../../../../../../shared/program-status/facet'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  AgentProviderSessionMetadata,
  ResumableTuiAgent,
  SleepingAgentLaunchConfig
} from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

export type AgentStatusWorktreeShutdownReason = 'manual-sleep' | 'remove-worktree'

export type AllAgentSessionCaptureMode = 'periodic' | 'quit'

export type DropAgentStatusByWorktreeOptions = {
  shutdownReason?: AgentStatusWorktreeShutdownReason
}

export type DropAgentStatusOptions = {
  /** Pane death permits cutoff/manual-unread cleanup; row dismissal preserves them so later hooks cannot resurrect cleared history. */
  paneRemoved?: boolean
  /** A person dismissed the row of this saved thread; its agent may still run in the pane. */
  dismissedThread?: string
}

export type DropAgentStatusByTabPrefixOptions = {
  worktreeId?: string
  /** Retraction may be contact loss; preserve cutoff/manual-unread for same-pane reconnect republication. */
  preserveActivityClearedState?: boolean
}

export type AgentLaunchConfigRegistrationMetadata = {
  customCliAgent?: CustomCliAgentRowInput
  agentType?: AgentType
  launchToken?: string
  tabId?: string
  leafId?: string
  terminalHandle?: string
  providerSession?: AgentProviderSessionMetadata
}

export type AgentLaunchConfigRegistryEntry = {
  launchConfig: SleepingAgentLaunchConfig
  registeredAt: number
  identity: AgentLaunchConfigRegistrationMetadata
}

export type AgentStatusPayload = ParsedAgentStatusPayload & {
  paneSleep?: AgentStatusEntry['paneSleep']
  subagentObservation?: AgentStatusEntry['subagentObservation']
  personSentAt?: AgentStatusEntry['personSentAt']
  pendingPromptIds?: AgentStatusEntry['pendingPromptIds']
  turnFaultId?: AgentStatusEntry['turnFaultId']
  /** The host's child views for a structured session; see `AgentStatusEntry.children`. */
  children?: AgentStatusEntry['children']
  orchestration?: AgentStatusOrchestrationContext
  promptInteractionKey?: string
  restoredUnconfirmed?: boolean
  /** Optional ingress provenance, currently unread; omission preserves existing output (STA-4293, agent-status-observation.ts). */
  observation?: AgentStatusObservation
  /** `null` clears the facet; absent keeps it (the writer has no facet channel, e.g. renderer OSC). */
  programStatus?: ProgramStatusFacet | null
  /** `null` clears the wait reason; absent keeps it (e.g. renderer OSC). */
  waitReason?: string | null
}

export type AgentStatusTiming = {
  isReplay?: boolean
  /** Ordered authoritative sources may correct a prior publication clock. */
  allowOlderTimestamp?: boolean
  updatedAt?: number
  /** Observation clock for staleness; see `AgentStatusEntry.evidenceObservedAt`. */
  evidenceObservedAt?: number
  stateStartedAt?: number
  /** The host's turn start; see `AgentStatusEntry.turnStartedAt`. */
  turnStartedAt?: number
  /** The host's turn end; see `AgentStatusEntry.turnEndedAt`. */
  turnEndedAt?: number
  turnEndDisposition?: TurnEndDisposition
}

export type AgentStatusRouting = {
  tabId?: string
  worktreeId?: string
  terminalHandle?: string
  connectionId?: string | null
  /** The paired server this row's structured update came from; null clears the stamp. */
  mirroredFromHostId?: ExecutionHostId | null
}

export type AgentStatusMetadata = {
  authorityRestartId?: string
  /** Structured status rows remain fresh while the host owns the session; cleared on feed loss. */
  structuredHostOwned?: true
  providerSession?: AgentProviderSessionMetadata
  orcaSessionId?: string | null
  /** Null is a host statement that no Orca launch runs; absent says nothing. */
  launchConfig?: SleepingAgentLaunchConfig | null
  launchToken?: string
  terminalResumeEligible?: false
  executionHost?: 'shared'
  paneOwner?: { agent: AgentType; session: string }
}

export type AgentStatusUpdate = {
  kind?: 'status'
  paneKey: string
  payload: AgentStatusPayload
  terminalTitle?: string
  timing?: AgentStatusTiming
  routing?: AgentStatusRouting
  metadata?: AgentStatusMetadata
}

export type AgentProviderSessionTiming = { updatedAt?: number }

export type AgentProviderSessionRouting = {
  tabId?: string
  worktreeId?: string
  connectionId?: string | null
}

export type AgentProviderSessionRecordMetadata = {
  launchToken?: string
  launchConfig?: SleepingAgentLaunchConfig | null
}

export type AgentProviderSessionUpdate = {
  kind: 'providerSession'
  paneKey: string
  agent: ResumableTuiAgent
  providerSession: AgentProviderSessionMetadata
  timing?: AgentProviderSessionTiming
  routing?: AgentProviderSessionRouting
  metadata?: AgentProviderSessionRecordMetadata
}

/** Patch only a live row's OSC 7501 facet; no state, timing, notification or attention effects. */
export type AgentProgramStatusUpdate = {
  kind: 'programStatus'
  paneKey: string
  /** `null` clears the facet. */
  programStatus: ProgramStatusFacet | null
}

/** Patch only a live row's external wait reason; no state, timing, notification or attention effects. */
export type AgentWaitReasonUpdate = {
  kind: 'waitReason'
  paneKey: string
  /** `null` clears the wait reason. */
  waitReason: string | null
}

export type AgentStatusBatchUpdate =
  | AgentStatusUpdate
  | AgentProviderSessionUpdate
  | AgentProgramStatusUpdate
  | AgentWaitReasonUpdate

export type AgentStatusBatchTransaction = {
  getState: () => AppState
  apply: (update: AgentStatusBatchUpdate) => boolean
  afterCommit: (effect: () => void) => void
}

/** Ephemeral accepted live-row mutations; missing references describe creation/deletion. */
export type AgentStatusChange = {
  paneKey: string
  previous: AgentStatusEntry | undefined
  current: AgentStatusEntry | undefined
}
export type AgentStatusChangeListener = (changes: readonly AgentStatusChange[]) => void
