import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { RuntimeCommands } from '../construction/runtime-commands-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { RuntimeRepositorySettingsController } from '../repositories/runtime-repository-settings-controller'
import type { RuntimeRemoteFetchController } from '../repositories/runtime-remote-fetch-controller'
import type { RestoredPanes } from '../session-lifecycle/restored-panes-contract'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type {
  RemoveManagedWorktreeOptions,
  RuntimeWorktreeRemovalTarget
} from './catalog/runtime-worktree-selection'
import type { WorkspaceLookups } from './catalog/workspace-lookups-contract'
import type { WorkspaceLifecycleQueue } from './lifecycle/workspace-lifecycle-queue'
import type { ManagedWorktreeMetadataUpdates } from './metadata/managed-worktree-metadata-updates'
import type { ResolveWorktreeRemovalTargetOptions } from './removal/runtime-worktree-removal-target'
import type { WorkspaceRemoval } from './removal/workspace-removal-contract'
import type { SavedSessions } from './session-hosts/saved-sessions-contract'
import type { WorkspaceSleepCoordinator } from './sleep/workspace-sleep-runtime'
import type { ProvisionedTabLayout } from './startup/provisioned-tab-layout'

/** Workspace metadata, sleep, base branches and removal requests. */
export type RuntimeWorkspaces = {
  readonly remoteFetches: RuntimeRemoteFetchController
  readonly workspaceLifecycle: WorkspaceLifecycleQueue | null
  readonly workspaceSleep: WorkspaceSleepCoordinator
  readonly provisionedTabs: ProvisionedTabLayout
  readonly metadataUpdates: ManagedWorktreeMetadataUpdates

  showRepo: RuntimeRepositorySettingsController['show']
  beforeEditorSave(path: string): Promise<((saved: string) => void) | null>
  onUnreadStateWritten(listener: () => void): () => void
  clearOptimisticReconcileToken(worktreeId: string): void
  removeManagedWorktree(
    worktreeSelector: string,
    options?: RemoveManagedWorktreeOptions
  ): Promise<
    RemoveWorktreeResult & {
      warning?: string
    }
  >
  assertNoLiveChildWorker(targetIds: string | readonly string[], hostId?: ExecutionHostId): void
  resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    options?: ResolveWorktreeRemovalTargetOptions
  ): Promise<RuntimeWorktreeRemovalTarget>
}

export type RuntimeWorkspacesDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  bots: RuntimeBots
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  restoredPanes: RestoredPanes
  resume: AgentResume
  commands: RuntimeCommands
  workspaceRemoval: WorkspaceRemoval
  projects: RuntimeProjects
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_WORKSPACES_API = [
  'activateManagedWorktree',
  'adoptManagedProvisionedRoot',
  'archiveManagedWorktree',
  'assertNoLiveChildWorker',
  'beforeEditorSave',
  'clearOptimisticReconcileToken',
  'countUnreadWorkspaces',
  'describeRecipeWorkspaceEnvironments',
  'finishInterruptedWorktreeRemovals',
  'forceDeletePreservedBranch',
  'getTerminalSleepClientEventSnapshot',
  'holdWorkspaceVmOpen',
  'noteWorkspaceReopened',
  'notifyWorkspaceSleep',
  'onUnreadStateWritten',
  'ownsRecipeWorkspaceRemoval',
  'persistManagedWorktreeSortOrder',
  'prefetchManagedWorktreeCreateBase',
  'previewNestedManagedWorktreeRemoval',
  'probeWorktreeDrift',
  'remoteFetches',
  'removeManagedWorktree',
  'removeManagedWorktreeWithNested',
  'removeRecipeWorkspace',
  'removeRecipeWorkspaceVm',
  'resolveManagedMrBase',
  'resolveManagedPrBase',
  'resolveWorktreeRemovalTarget',
  'restoreArchivedWorktree',
  'savedTabsForWorktree',
  'setRecipeWorkspaceRemoval',
  'sleepManagedWorktree',
  'sleepWorkspaces',
  'stopLocalWorkspaceChats',
  'suspendWorkspaceVm',
  'updateManagedWorktreeMeta',
  'wakeWorkspaceVm',
  'workspaceLifecycle',
  'workspaceSleepPlatform',
  'workspaceVmState'
] as const
