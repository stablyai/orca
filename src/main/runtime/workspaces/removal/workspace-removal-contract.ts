import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeBrowser } from '../../browser/runtime-browser-contract'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { RuntimePreservedBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import type { TeammateWorkspaceEnding } from '../../session-tabs/person/teammate-workspace-frame'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { UnknownWorkspaceTerminal } from '../../terminal/adoption/unshown-live-terminal-placement'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../../terminal/stop/terminal-stops-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type { RuntimeWorkspaces } from '../runtime-workspaces-contract'
import type { InterruptedWorktreeRemovals } from './interrupted-worktree-removals'
import type { ManagedWorktreeRemoval } from './managed-worktree-removal'
import type { RuntimeNestedWorktreeRemoval } from './runtime-nested-worktree-removal'

/** Removes a workspace and everything kept for it. */
export type WorkspaceRemoval = {
  readonly teammateWorkspaceEnding: TeammateWorkspaceEnding
  readonly preservedBranchCleanup: RuntimePreservedBranchCleanup
  readonly nestedWorktreeRemoval: RuntimeNestedWorktreeRemoval
  readonly interruptedRemovals: InterruptedWorktreeRemovals
  readonly managedRemoval: ManagedWorktreeRemoval

  /** Takes live terminals whose workspace is unknown; ends only those Git proves removed, or whose project was removed here. */
  endTerminalsOfRemovedWorkspaces(terminals: readonly UnknownWorkspaceTerminal[]): Promise<void>

  removeWorktreeMetadataAndHistory(
    store: RuntimeStore,
    worktreeId: string,
    hostId?: ExecutionHostId,
    options?: {
      dropAgentTrust?: boolean
      keepArchivedMeta?: boolean
      snapshotPruneBatchId?: string
    }
  ): Promise<void>
}

export type WorkspaceRemovalDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  browser: RuntimeBrowser
  tabs: SessionTabLists
  stops: TerminalStops
  commands: RuntimeCommands

  workspaces: Late<
    RuntimeWorkspaces,
    | 'assertNoLiveChildWorker'
    | 'clearOptimisticReconcileToken'
    | 'removeManagedWorktree'
    | 'resolveWorktreeRemovalTarget'
  >
}
