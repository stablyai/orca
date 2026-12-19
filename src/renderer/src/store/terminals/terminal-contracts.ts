import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabSplitTarget } from '../slices/tabs/tabs-slice-contract'
import type { TerminalState } from './terminal-state'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import type { HostSessionSlices } from '@/lib/workspace/persistence/workspace-session-host-split'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'

export type TerminalCreationExecutionFacts = {
  hostId: ExecutionHostId
  connectionId: string | null
  platform: NodeJS.Platform
  isRemote: boolean
  isWsl: boolean
  projectRuntime?: ProjectExecutionRuntimeResolution
}

/** In-memory recovery claim consumed only after the resumed terminal hook becomes live. */
export type AutomaticAgentResumeClaim = {
  worktreeId: string
  launchAgent: TuiAgent
  providerSession: AgentProviderSessionMetadata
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
  /** Runtime partitions the cold read loaded; omitted leaves the store's copy. */
  hydratedRuntimeSessionHostIds?: ExecutionHostId[]
} & WorkspaceSessionHydrationOptions

export type TerminalTabCreateOptions = {
  pendingActivationSpawn?: boolean
  initialPtyId?: string
  executionFacts?: TerminalCreationExecutionFacts
  /** Stable leaf identity: an already-live pane's, or a host launch's pane before its process. */
  initialLeafId?: string
  /** Published atomically with the tab so its first mount cannot spawn a bare shell. */
  pendingStartup?: TerminalState['pendingStartupByTabId'][string]
  /** The first terminal's cwd only, published with the tab so whoever starts it reads it. */
  initialCwd?: string
  /** Published atomically with pendingStartup for automatic resume ownership. */
  automaticResumeClaim?: AutomaticAgentResumeClaim
  activate?: boolean
  /** Let the initiating menu own focus, even when main draws this tab later. */
  autoFocus?: boolean
  /** Places the new tab immediately after this in-group tab on initial draw and in main. */
  afterTabId?: string
  /** Creates the tab in a new split group instead of targetGroupId. */
  split?: TabSplitTarget
  recordInteraction?: boolean
  id?: string
  /** `id` is a mirrored host tab's `web-terminal-` id, minted here and never taken from IPC. */
  mirroredHostTab?: boolean
  launchAgent?: TuiAgent
  /** The pane a host `agent.launch` laid out before its agent existed, while its fate is open. */
  agentLaunchPane?: TerminalTab['agentLaunchPane']
  quickCommandLabel?: string | null
  viewMode?: Tab['viewMode']
  startupCwd?: string
  forceHostRuntime?: boolean
  /** Force immediate local draw for callers that mutate the new tab synchronously right after createTab. */
  drawLocally?: boolean
  /** This call's placement is already decided (reopen replay); never redirect it beside a lone pane. */
  placementFixed?: boolean
}
