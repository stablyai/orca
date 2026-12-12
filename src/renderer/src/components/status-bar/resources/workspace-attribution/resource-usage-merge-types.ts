import type { BrowserWorkspace } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  ChatAgentMemory,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { AgentOwnershipEvidence } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'

/** Null means no process sample, commonly for SSH PTYs; render an em dash. */
export type Metric = number | null

/** One `pty.listSessions()` row. Aliased so ownership evidence cannot be dropped locally. */

export type UnifiedSessionRow = {
  sessionId: string
  incarnationId?: string
  paneKey: string | null
  pid: number
  /** Live pane titles change often, so they are applied where the row renders, not in the merge. */
  label: string
  /** The tab whose live pane title, when it has one, replaces `label`. */
  liveTitleTabId?: string
  bound: boolean
  /** Ownership as the provider could establish it; anything but `absent` means confirm first. */
  agentOwnership: AgentOwnershipEvidence
  tabId: string | null
  cpu: Metric
  memory: Metric
  hasLocalSamples: boolean
  /** Sampled on a paired server; this client cannot end it. */
  readOnly?: true
  /** A teammate's terminal on this machine, named for its End confirm. */
  teammateName?: string
}

export type UnifiedWorktreeRow = {
  worktreeId: string
  worktreeName: string
  repoId: string
  repoName: string
  cpu: Metric
  memory: Metric
  history: number[]
  hasLocalSamples: boolean
  /** Execution-host metadata drives the remote chip; missing samples do not. */
  isRemote: boolean
  /** Paired server that sampled this row; absent for this machine and SSH rows. */
  hostLabel?: string
  /** Id of the paired server that sampled this row; groups it under that host. */
  sampledHostId?: `runtime:${string}`
  sessions: UnifiedSessionRow[]
  /** The paired machine that sampled this row; its chats open there. */
  runtimeHostId?: string
  /** A paired machine's workspace this window doesn't place there; its chats can't be opened from here. */
  unplaced?: true
  /** Chat agents the sampling machine attributed to this workspace; absent when it has none. */
  chats?: readonly ChatAgentMemory[]
  browsers: BrowserWorkspace[]
  /** A teammate's group on this machine rather than a workspace: avatar and name, no navigation. */
  teammate?: { name: string }
}

export type UnifiedProjectGroup = {
  repoId: string
  repoName: string
  cpu: Metric
  memory: Metric
  /** True when any workspace in this project runs over SSH. */
  hasRemoteChildren: boolean
  worktrees: UnifiedWorktreeRow[]
}

export type MergeContext = {
  tabsByWorktree: Record<string, TerminalTab[]>
  ptyIdsByTabId: Record<string, string[]>
  /** From useAppStore: persisted per-leaf PTY wake hints for deferred reattach. */
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot>
  /** From useAppStore: SSH sessions known live but not yet reattached; no other binding sees them. */
  deferredSshSessionIdsByTabId?: Record<string, string>
  /** From useAppStore: false until renderer state can distinguish bound/orphan. */
  workspaceSessionReady: boolean
  /** Project display names for sampled and daemon-only groups. */
  repoDisplayNameById: Map<string, string>
  /** Repo connectionId by repo id (null/missing == local). */
  repoConnectionIdById: Map<string, string | null>
  /** Runtime execution host id by repo id (missing == not hosted by a paired server). */
  repoRuntimeHostIdById: Map<string, string>
  /** Process samples each paired server reported for its own workspaces. */
  runtimeHostResources?: readonly RuntimeHostResourceSample[]
  /** Browser inventory is open-only; the Resource Manager never scans it in the background. */
  browserTabsByWorktree?: Record<string, BrowserWorkspace[]>
  /** Canonical workspace names and grouping for every resource source. */
  worktreeById?: ReadonlyMap<string, Worktree>
  /** Ids present on more than one execution host; their catalog row cannot name a host. */
  ambiguousWorktreeIds?: ReadonlySet<string>
}

export type RuntimeHostResourceSample = {
  hostId: `runtime:${string}`
  hostLabel: string
  worktrees: readonly WorktreeMemory[]
  unattributedTerminalCount?: number
}
