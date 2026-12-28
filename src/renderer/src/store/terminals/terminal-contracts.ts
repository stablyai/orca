import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import type { HostSessionSlices } from '@/lib/workspace/persistence/workspace-session-host-split'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'

export type TerminalCreationExecutionFacts = {
  hostId: ExecutionHostId
  connectionId: string | null
  /** Null until a remote host reports its OS. */
  platform: NodeJS.Platform | null
  isRemote: boolean
  isWsl: boolean
  projectRuntime?: ProjectExecutionRuntimeResolution
}

/** In-memory recovery claim consumed only after the resumed terminal hook becomes live. */
export type AutomaticAgentResumeClaim = {
  worktreeId: string
  launchAgent: TuiAgent
  providerSession: AgentProviderSessionMetadata
  /** The gone pane whose sleeping record this tab resumes. */
  recordPaneKey: string
}

/** Agents whose panes restart in place onto a newly selected account. */
export type AccountRestartAgent = 'codex' | 'claude' | 'antigravity'

export type CodexRestartConsent = {
  /** Original PTY id consented for bulk restart; blocks silent reuse across PTY rebind/migration. */
  originalPtyId: string
  nextAccountId?: string | null
  nextAccountLabel: string
  /** Execution-runtime + selection lane key consented for this bulk restart. */
  runtimeLaneKey: string
  tabId: string
  leafId: string | null
  wasBusyOrUncertain: boolean
  wasFresh: boolean
  /** Only the clicked pane should take focus during a mounted bulk restart. */
  focusOnRestart: boolean
}

export type CodexRestartNotice = {
  previousAccountLabel: string
  nextAccountLabel: string
  /** Labels are display-only; account ids disambiguate equal labels and A→B→A collapse. */
  previousAccountId?: string | null
  nextAccountId?: string | null
  /** Spawn/switch selection lane recorded when the notice was created; absent fails closed out of bulk. */
  laneKey?: string
  /** Accepted restart remains tracked so a failed execution can reopen instead of input-blocking invisibly. */
  restartRequested?: true
  /** Present only while `restartRequested` is set for a bulk-consented Codex restart. */
  restartConsent?: CodexRestartConsent
  /** Dismissal outlives the prompt while explicitly preventing that notice from blocking pane input. */
  dismissed?: true
}

export type HydrateWorkspaceSessionOptions = {
  runtimeHostIdByWorkspaceSessionKey?: Record<string, ExecutionHostId>
  /** Rows parked for hosts that lost a contested workspace id; omitted leaves the store's copy. */
  contestedHostWorkspaceSessions?: HostSessionSlices
  /** Partition each restored session key was read from; omitted leaves the store's copy. */
  contestedPrimaryHostBySessionKey?: Record<string, ExecutionHostId>
  /** Restored session keys whose terminal tabs came from a paired server's saved session. */
  serverSavedTerminalKeys?: ReadonlySet<string>
  /** Runtime partitions the cold read loaded; omitted leaves the store's copy. */
  hydratedRuntimeSessionHostIds?: ExecutionHostId[]
} & WorkspaceSessionHydrationOptions
