import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { RuntimeProjects } from '../../repositories/runtime-projects-contract'
import type { SessionTabClosing } from '../../session-lifecycle/close/session-tab-closing-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { SidebarInputs } from '../../sidebar-inputs/sidebar-inputs-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { prunePendingWorktreesForItemGone } from '../../window-ownership/runtime-window-ownership-bot-catalog'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type { RuntimeWorkspaces } from '../runtime-workspaces-contract'
import type { SavedSessions } from '../session-hosts/saved-sessions-contract'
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
  armSetupTabAutoClose(ptyId: string, completionToken: string, options?: { handle?: string }): void
  expectSetupTabAutoClose(worktreeId: string, completionToken: string): void
  isSetupTabAutoCloseEnabled(): boolean
  adoptRegisteredPtyForSetupAutoClose(ptyId: string, worktreeId: string): void
  noteSpawnCommittedForSetupAutoClose(ptyId: string): void
  forgetSetupAutoCloseOnPtyExit(ptyId: string, exitIncarnationId?: string): void
}

export type WorkspaceCreationsDeps = {
  mainSurfaces: MainSurfaces
  commands: RuntimeCommands
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  tabClose: SessionTabClosing
  startupPrompts: StartupPrompts
  launches: TerminalLaunches
  workers: AgentWorkers
  projects: RuntimeProjects
  workspaces: RuntimeWorkspaces
  sidebar: SidebarInputs
}
