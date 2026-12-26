/** What the saved profile knows of worktrees in a distro: their chats, and checkouts inside them. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import {
  movedFolderInDistro,
  movedFolderPath,
  type MovedFolder,
  type MovedFolders
} from '../../../../shared/wsl-move/moved-folder-path'
import { isLocalFolderWorkspace, isLocalRepo } from '../wsl-drive-unc-project-scope'
import type { DistroWorktreeMove } from './distro-worktree-move-journal'

export type SavedWorktreeState = Pick<PersistedState, 'repos' | 'worktreeMeta' | 'workspaceSession'>

/**
 * Agents look their conversation up by folder, so one that sleeps, or a chat, could not go on in
 * the new one. Null when there is none; otherwise the open chats by name, or the workspaces where
 * agents sleep, and always the workspaces to look in.
 */
export function findResumableAgents(
  { workspaceSession }: PersistedState,
  worktreeIds: ReadonlySet<string>
): { openChats: string[]; workspaceIds: string[] } | null {
  const chatOwners = Object.entries(workspaceSession.unifiedTabs ?? {}).flatMap(([owner, tabs]) => {
    const id = normalizeWorkspaceSessionKeyToWorkspaceId(owner)
    const names = tabs
      .filter(({ contentType }) => contentType === 'agent-session')
      .map(({ customLabel, label }) => customLabel || label)
    return worktreeIds.has(id) && names.length > 0 ? { id, names } : []
  })
  if (chatOwners.length > 0) {
    return {
      openChats: chatOwners.flatMap(({ names }) => names),
      workspaceIds: chatOwners.map(({ id }) => id)
    }
  }
  const sleeping = Object.values(workspaceSession.sleepingAgentSessionsByPaneKey ?? {})
    .map(({ worktreeId }) => worktreeId)
    .filter((id) => worktreeIds.has(id))
  return sleeping.length > 0 ? { openChats: [], workspaceIds: sleeping } : null
}

/** Where these workspaces lie in the distro, as Linux names it. */
export function foldersOfWorkspaces(
  saved: Pick<PersistedState, 'folderWorkspaces'>,
  distro: string,
  workspaceIds: readonly string[]
): string[] {
  const folders = workspaceIds.flatMap((id) => {
    const scope = parseWorkspaceKey(id)
    const path =
      scope?.type === 'folder'
        ? saved.folderWorkspaces?.find((folder) => folder.id === scope.folderWorkspaceId)
            ?.folderPath
        : splitWorktreeId(id)?.worktreePath
    return path ? (wslUncPathToLinux(path, distro) ?? path) : []
  })
  return [...new Set(folders)]
}

/**
 * Every checkout saved state names in the distro, also hidden or forgotten ones Git no longer
 * lists: one inside the old folder stays there with its files. No folder project is one.
 */
export function savedCheckouts(saved: SavedWorktreeState, distro: string): string[] {
  const { tabsByWorktree, unifiedTabs, openFilesByWorktree } = saved.workspaceSession
  const folderRepoIds = new Set(saved.repos.filter(isFolderRepo).map(({ id }) => id))
  const ids = [
    ...Object.keys(saved.worktreeMeta),
    ...[tabsByWorktree, unifiedTabs, openFilesByWorktree]
      .flatMap((byOwner) => Object.keys(byOwner ?? {}))
      .map(normalizeWorkspaceSessionKeyToWorkspaceId)
  ]
  const folders = [
    ...ids.flatMap((id) => {
      const worktree = splitWorktreeId(id)
      return worktree && !folderRepoIds.has(worktree.repoId) ? worktree.worktreePath : []
    }),
    ...saved.repos.flatMap((repo) =>
      isFolderRepo(repo)
        ? []
        : [
            repo.path,
            ...(repo.forgottenWorktreePaths ?? []),
            ...(repo.importedExternalWorktreePaths ?? [])
          ]
    )
  ]
  return folders.flatMap((folder) => wslUncPathToLinux(folder, distro) ?? [])
}

/**
 * Folder projects inside an old folder that Git didn't make again in the new one, such as one in an
 * ignored folder. Any other follows: its files are in both, and work goes on in the new one.
 */
export function foldersLeftBehind(
  saved: Pick<PersistedState, 'repos' | 'folderWorkspaces'>,
  { distro, worktrees }: Pick<DistroWorktreeMove, 'distro' | 'worktrees'>
): string[] {
  return [
    ...saved.repos.filter(isFolderRepo).map(({ path }) => path),
    ...(saved.folderWorkspaces ?? []).map(({ folderPath }) => folderPath)
  ]
    .flatMap((folder) => wslUncPathToLinux(folder, distro) ?? [])
    .filter((folder) =>
      worktrees.some(
        ({ oldPath, targetPath }) =>
          folder.startsWith(`${oldPath}/`) &&
          !existsSync(join(targetPath, folder.slice(oldPath.length)))
      )
    )
}

/** Folder projects and folder workspaces at or inside a moved folder: they go where it went. */
export function foldersThatFollow(
  saved: Pick<PersistedState, 'repos' | 'folderWorkspaces' | 'projectGroups'>,
  folders: MovedFolders
): { repoIds: string[]; moved: MovedFolder[] } {
  const newPlaceOf = (path: string): MovedFolder[] => {
    const from = wslUncPathToLinux(path, folders.distro)
    const to = movedFolderPath(path, folders)
    const toInDistro = from && movedFolderInDistro(from, folders)
    return from && to && toInDistro ? [{ from, to, toInDistro }] : []
  }
  const projects = saved.repos
    .filter((repo) => isFolderRepo(repo) && isLocalRepo(repo))
    .flatMap(({ id, path }) => newPlaceOf(path).map((folder) => ({ id, folder })))
  return {
    repoIds: projects.map(({ id }) => id),
    moved: [
      ...projects.map(({ folder }) => folder),
      ...(saved.folderWorkspaces ?? [])
        .filter((workspace) => isLocalFolderWorkspace(saved, workspace))
        .flatMap(({ id, folderPath }) =>
          newPlaceOf(folderPath).map((folder) => ({ ...folder, folderWorkspaceId: id }))
        )
    ]
  }
}

/** The conversations open in a tab of any workspace. */
export function openChatIds({ workspaceSession }: SavedWorktreeState): Set<string> {
  return new Set(
    Object.values(workspaceSession.unifiedTabs ?? {})
      .flat()
      .flatMap((tab) => (tab.contentType === 'agent-session' ? [tab.entityId] : []))
  )
}
