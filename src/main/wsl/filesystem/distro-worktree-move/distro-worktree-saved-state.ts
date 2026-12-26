/** What the saved profile knows of worktrees in a distro: their chats, and checkouts inside them. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import type { DistroWorktreeMove } from './distro-worktree-move-journal'

export type SavedWorktreeState = Pick<PersistedState, 'repos' | 'worktreeMeta' | 'workspaceSession'>

/**
 * Agents look their conversation up by folder, so one that sleeps, or a chat, could not go on in
 * the new one. Null when there is none; otherwise the open chats by name.
 */
export function findResumableAgents(
  { workspaceSession }: PersistedState,
  worktreeIds: ReadonlySet<string>
): { openChats: string[] } | null {
  const sleeps = Object.values(workspaceSession.sleepingAgentSessionsByPaneKey ?? {}).some(
    ({ worktreeId }) => worktreeIds.has(worktreeId)
  )
  const openChats = Object.entries(workspaceSession.unifiedTabs ?? {})
    .filter(([owner]) => worktreeIds.has(normalizeWorkspaceSessionKeyToWorkspaceId(owner)))
    .flatMap(([, tabs]) => tabs)
    .filter(({ contentType }) => contentType === 'agent-session')
    .map(({ customLabel, label }) => customLabel || label)
  return sleeps || openChats.length > 0 ? { openChats } : null
}

/**
 * Every checkout saved state names in the distro, also hidden or forgotten ones Git no longer
 * lists: one inside the old folder stays there with its files.
 */
export function savedCheckouts(saved: SavedWorktreeState, distro: string): string[] {
  const { tabsByWorktree, unifiedTabs, openFilesByWorktree } = saved.workspaceSession
  const ids = [
    ...Object.keys(saved.worktreeMeta),
    ...[tabsByWorktree, unifiedTabs, openFilesByWorktree]
      .flatMap((byOwner) => Object.keys(byOwner ?? {}))
      .map(normalizeWorkspaceSessionKeyToWorkspaceId)
  ]
  const folders = [
    ...ids.flatMap((id) => splitWorktreeId(id)?.worktreePath ?? []),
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

/** The conversations open in a tab of any workspace. */
export function openChatIds({ workspaceSession }: SavedWorktreeState): Set<string> {
  return new Set(
    Object.values(workspaceSession.unifiedTabs ?? {})
      .flat()
      .flatMap((tab) => (tab.contentType === 'agent-session' ? [tab.entityId] : []))
  )
}
