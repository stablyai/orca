import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { GitRemoteIdentity } from '../../../../shared/git/remotes/git-remote-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { DetectedWorktreeListResult, Worktree } from '../../../../shared/worktree/types'
import { sessionTicketSlug } from './quibo-session-ticket'
import type { QuiboComputerOption } from './quibo-shell-types'

export type QuiboComputerSession = {
  id: string
  hostId: ExecutionHostId
  computerId: string
  label: string
  /** The repository, project group or folder that holds the workspace. */
  project: string
  live: boolean
  /** The repository's main checkout, or a folder workspace. */
  ownFolder: boolean
  ticketSlug: string | null
  /** The repository's own folder, or the folder workspace's. */
  path: string
  /** Null for a folder, or when the remote is not known. */
  remote: GitRemoteIdentity | null
}

export type QuiboSessionSources = {
  /** Repositories of every computer. */
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
  detectedWorktreesByRepo: Readonly<Record<string, DetectedWorktreeListResult>>
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  /** A bot's chat is no session: the bot itself is listed. */
  isBotHome: (workspace: FolderWorkspace) => boolean
  /** Workspaces with a running terminal, on any computer. */
  liveWorkspaceIds: ReadonlySet<string>
}

export type QuiboSessionsState =
  | 'ready'
  | 'connecting'
  | 'reconnecting'
  | 'offline'
  | 'loading'
  | 'unread'

export type QuiboSessionsReading = {
  /** Anything but `ready` means a missing session is not proof that it does not run. */
  state: QuiboSessionsState
  computers: readonly string[]
}

const LOCAL_COMPUTER_ID = 'local'

export function computerHostId(computer: QuiboComputerOption): ExecutionHostId {
  return computer.target.kind === 'environment'
    ? toRuntimeExecutionHostId(computer.target.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

/** SSH hosts are reached through this computer, so their sessions belong to it. */
export function computerIdOfHost(hostId: ExecutionHostId): string {
  const host = parseExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : LOCAL_COMPUTER_ID
}

function lastFolder(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1) || path
  )
}

/** Every open workspace, plus the hidden or archived ones where a terminal still runs. */
export function collectComputerSessions(
  { isAllMachines, ...computer }: QuiboComputerOption,
  sources: QuiboSessionSources
): QuiboComputerSession[] {
  const { liveWorkspaceIds } = sources
  const inScope = (hostId: ExecutionHostId): boolean =>
    isAllMachines || computerIdOfHost(hostId) === computer.id
  const repos = sources.repos.filter((repo) => inScope(getRepoExecutionHostId(repo)))
  const sessions = new Map<string, QuiboComputerSession>()
  const add = (
    id: string,
    hostId: ExecutionHostId,
    session: Pick<
      QuiboComputerSession,
      'label' | 'project' | 'ownFolder' | 'ticketSlug' | 'path' | 'remote'
    >
  ): void => {
    if (inScope(hostId) && !sessions.has(id)) {
      const computerId = computerIdOfHost(hostId)
      sessions.set(id, { id, hostId, computerId, live: liveWorkspaceIds.has(id), ...session })
    }
  }
  for (const repo of repos) {
    const addWorktree = (worktree: Worktree): void =>
      add(worktree.id, getWorktreeExecutionHostId(worktree, repo), {
        label: worktree.displayName || repo.displayName,
        project: repo.displayName,
        ownFolder: worktree.isMainWorktree,
        ticketSlug: sessionTicketSlug(worktree),
        path: repo.path,
        remote: repo.gitRemoteIdentity ?? null
      })
    const listed = selectWorktreesByRepo(sources)[repo.id] ?? []
    listed.filter(({ isArchived }) => !isArchived).forEach(addWorktree)
    ;[...listed, ...(selectDetectedWorktreesByRepo(sources)[repo.id]?.worktrees ?? [])]
      .filter(({ id }) => liveWorkspaceIds.has(id))
      .forEach(addWorktree)
  }
  for (const workspace of selectFolderWorkspaces(sources)) {
    const id = folderWorkspaceKey(workspace.id)
    if ((!workspace.isArchived || liveWorkspaceIds.has(id)) && !sources.isBotHome(workspace)) {
      const group = sources.projectGroups.find((entry) => entry.id === workspace.projectGroupId)
      add(id, getFolderWorkspaceHostId(workspace, sources.projectGroups), {
        label: workspace.name || lastFolder(workspace.folderPath),
        project: group?.name ?? lastFolder(workspace.folderPath),
        ownFolder: true,
        ticketSlug: sessionTicketSlug({ path: workspace.folderPath, branch: '' }),
        path: workspace.folderPath,
        remote: null
      })
    }
  }
  // A terminal can arrive before the list that names its workspace.
  for (const id of liveWorkspaceIds) {
    const parsed = sessions.has(id) ? null : splitWorktreeIdForFilesystem(id)
    const owners = repos.filter((repo) => repo.id === parsed?.repoId)
    if (parsed && owners.length === 1) {
      add(id, getWorktreeExecutionHostId({}, owners[0]), {
        label: lastFolder(parsed.worktreePath),
        project: owners[0].displayName,
        ownFolder:
          normalizeRuntimePathForComparison(parsed.worktreePath) ===
          normalizeRuntimePathForComparison(owners[0].path),
        ticketSlug: sessionTicketSlug({ path: parsed.worktreePath, branch: '' }),
        path: owners[0].path,
        remote: owners[0].gitRemoteIdentity ?? null
      })
    }
  }
  return [...sessions.values()]
}

/** Whether the computer's workspace lists arrived; a failed read must never pass for "none". */
export function computerSessionsState(
  computer: QuiboComputerOption,
  repos: readonly Repo[],
  {
    catalogHostIds,
    detectedWorktreesByRepo
  }: {
    catalogHostIds: ReadonlySet<string>
    detectedWorktreesByRepo: QuiboSessionSources['detectedWorktreesByRepo']
  }
): QuiboSessionsState {
  if (computer.connection !== 'connected') {
    return computer.connection
  }
  if (!catalogHostIds.has(computerHostId(computer))) {
    return 'loading'
  }
  return workspaceListsState(repos, detectedWorktreesByRepo)
}

export function workspaceListsState(
  repos: readonly Repo[],
  detectedWorktreesByRepo: QuiboSessionSources['detectedWorktreesByRepo']
): QuiboSessionsState {
  const lists = repos.map((repo) => detectedWorktreesByRepo[repo.id])
  if (lists.some((list) => list && !list.authoritative && list.worktrees.length === 0)) {
    return 'unread'
  }
  return lists.some((list) => !list) ? 'loading' : 'ready'
}

const WORST_FIRST: readonly QuiboSessionsState[] = [
  'offline',
  'unread',
  'reconnecting',
  'connecting',
  'loading'
]

/** What could not be read, worst first; empty when every list arrived. */
export function groupSessionsReadings(
  readings: readonly { name: string; state: QuiboSessionsState }[]
): QuiboSessionsReading[] {
  return WORST_FIRST.map((state) => ({
    state,
    computers: readings.filter((reading) => reading.state === state).map(({ name }) => name)
  })).filter(({ computers }) => computers.length > 0)
}
