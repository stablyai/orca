import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { RuntimeCommands } from '../construction/runtime-commands-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { Late } from '../parts/late'
import type { StructuredChatHost } from '../session-tabs/chat/structured-chat-host-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../terminal/stop/terminal-stops-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { WorkspaceCreations } from '../workspaces/creation/workspace-creations-contract'
import type { BotWorktreeLineageController } from '../workspaces/lineage/runtime-bot-worktree-lineage-controller'
import type { recordCreatedWorktreeLineage } from '../workspaces/lineage/runtime-worktree-lineage-recording'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from '../workspaces/lineage/runtime-worktree-lineage-resolution'
import type { WorkspaceRemoval } from '../workspaces/removal/workspace-removal-contract'
import type { RuntimeProjectGroupController } from './runtime-project-group-controller'
import type { RuntimeRepositoryCommands } from './runtime-repository-commands'

/** Repositories, project groups and worktree lineage. */
export type RuntimeProjects = {
  readonly worktreeLineage: BotWorktreeLineageController
  readonly projectGroups: RuntimeProjectGroupController
  readonly repositories: RuntimeRepositoryCommands

  /** `childRepo` scopes the parent to the new worktree's execution host (#12757). */
  resolveLineageForWorktreeCreate(
    input?: WorktreeLineageInput,
    childRepo?: Repo
  ): Promise<WorktreeLineageResolution>
  recordCreatedWorktreeLineage(
    worktree: Pick<Worktree, 'id' | 'instanceId'>,
    lineageResolution: WorktreeLineageResolution
  ): ReturnType<typeof recordCreatedWorktreeLineage>
}

export type RuntimeProjectsDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  browser: RuntimeBrowser
  queries: TerminalQueries
  chatHost: StructuredChatHost
  stops: TerminalStops
  commands: RuntimeCommands
  workspaceRemoval: WorkspaceRemoval

  workspaceCreation: Late<WorkspaceCreations, 'finishGroupFolderCreation'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_PROJECTS_API = [
  'enrichMissingRepoGitRemoteIdentities',
  'listWorkspaceLineage',
  'listWorktreeLineage',
  'repositories',
  'resolveCallerParentForAnotherStore',
  'resolveLineageForWorktreeCreate',
  'searchRepoRefs',
  'stopTerminalsForProject'
] as const
