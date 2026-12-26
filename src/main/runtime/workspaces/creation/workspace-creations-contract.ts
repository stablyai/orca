import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { RuntimeProjects } from '../../repositories/runtime-projects-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { prunePendingWorktreesForItemGone } from '../../window-ownership/runtime-window-ownership-bot-catalog'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type { RuntimeWorkspaces } from '../runtime-workspaces-contract'
import type { StartupPrompts } from '../startup/startup-prompts-contract'
import type { GroupFolderCreation } from './group-folder-creation'

/** Creates worktrees and folder workspaces, with their first terminals. */
export type WorkspaceCreations = {
  readonly pendingCreatedWorktrees: ReadonlyMap<WorkspaceIdentity, Worktree>

  finishGroupFolderCreation: GroupFolderCreation['finish']
  clearPendingCreatedWorktrees(): void
  forgetPendingCreatedWorktree(gone: Parameters<typeof prunePendingWorktreesForItemGone>[1]): void
  prunePendingCreatedWorktreesFromScan(): void
  /** A removed workspace no longer answers a retry of its create. */
  forgetWorktreeCreate(worktreeId: string): void
}

export type WorkspaceCreationsDeps = {
  commands: RuntimeCommands
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  startupPrompts: StartupPrompts
  launches: TerminalLaunches
  workers: AgentWorkers
  projects: RuntimeProjects
  workspaces: RuntimeWorkspaces
  sidebar: SidebarInputs
}

/** What the runtime service offers its callers from here. */
export const WORKSPACE_CREATIONS_API = [
  'createManagedWorktree',
  'dedupeWorktreeCreate',
  'noteWorkspaceCreated',
  'provisionManagedWorktreeTerminals',
  'waitForSetupTerminalCompletion'
] as const
