import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  HOME_BROWSE_WORKTREE_ID,
  collectExplorerBrowseChoices,
  explorerBrowseWorktreePath,
  resolveExplorerBrowseWorktree,
  type ExplorerBrowseWorktreeChoice,
  type WorktreeRowLike
} from './file-explorer-browse-worktree'
import {
  setBrowseFileExplorerWorktree,
  useBrowseFileExplorerWorktree
} from './use-browse-file-explorer-worktree'

/** The switcher props the toolbar's worktree picker consumes, ready to pass through. */
export type ExplorerBrowseWorktreeSwitcher = {
  choices: ExplorerBrowseWorktreeChoice[]
  value: string
  onPick: (id: string) => void
}

/**
 * The worktree the panel browses instead of the bot's own, remembered per panel. A stale pick
 * (deleted worktree, another repo) falls back to the panel's own root. Picking a sibling
 * worktree re-roots the explorer onto it; a row served by another file owner stays visible but
 * cannot be browsed from this panel.
 */
export function useFileExplorerBrowseWorktree(args: {
  activeWorktreeId: string | null
  activeWorktree: WorktreeRowLike | null
}): {
  browsedPath: string | null
  browsingOther: boolean
  browsedWorktreeId: string | null
  worktreeSwitcher: ExplorerBrowseWorktreeSwitcher | null
} {
  const { activeWorktreeId, activeWorktree } = args
  const pickedBrowseId = useBrowseFileExplorerWorktree(activeWorktreeId)
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const repoWorktrees = useMemo(() => {
    const state = useAppStore.getState()
    const byRepo = selectWorktreesByRepo(state)
    const detectedByRepo = selectDetectedWorktreesByRepo(state)
    if (activeRepo && isGitRepoKind(activeRepo)) {
      return [
        ...(byRepo?.[activeRepo.id] ?? []),
        ...(detectedByRepo?.[activeRepo.id]?.worktrees ?? [])
      ]
    }
    // Bot homes are folder workspaces: they name no repo, so offer every known worktree.
    return [
      ...Object.values(byRepo ?? {}).flat(),
      ...Object.values(detectedByRepo ?? {}).flatMap((result) => result?.worktrees ?? [])
    ]
  }, [activeRepo])
  const repos = useAppStore((s) => s.repos)
  const repoById = useMemo(() => {
    const byId = new Map((repos ?? []).map((repo) => [repo.id, repo]))
    return byId
  }, [repos])
  const isLocalHostId = (hostId: WorktreeRowLike['hostId']): boolean =>
    !hostId || hostId === LOCAL_EXECUTION_HOST_ID
  const isSameOwner = useCallback(
    (row: WorktreeRowLike): boolean => {
      const rowRepo = repoById.get(row.repoId)
      const rowIsRemote = !!rowRepo?.connectionId || !isLocalHostId(row.hostId)
      const activeIsRemote = !!activeRepo?.connectionId || !isLocalHostId(activeWorktree?.hostId)
      return (
        (!rowIsRemote && !activeIsRemote) ||
        (rowIsRemote === activeIsRemote &&
          (rowRepo?.connectionId ?? null) === (activeRepo?.connectionId ?? null) &&
          (row.hostId ?? null) === (activeWorktree?.hostId ?? null))
      )
    },
    [repoById, activeRepo, activeWorktree]
  )
  const browseChoices = useMemo(
    () => collectExplorerBrowseChoices({ activeWorktree, repoWorktrees, isSameOwner }),
    [activeWorktree, repoWorktrees, isSameOwner]
  )
  // Debug aid: inspect the picker's inputs from DevTools via window.__browseDebug.
  const debugWindow = window as unknown as { __browseDebug?: Record<string, unknown> }
  debugWindow.__browseDebug = {
    activeWorktreeId,
    activeRepoId: activeRepo?.id ?? null,
    activeRepoConn: activeRepo?.connectionId ?? null,
    activeWorktreeHostId: activeWorktree?.hostId ?? null,
    activeWorktreeRepoId: activeWorktree?.repoId ?? null,
    repoWorktreeCount: repoWorktrees?.length ?? 0,
    demoInRepoWorktrees: (repoWorktrees ?? []).some((row) => row.id.includes('demo-repo')),
    choicesCount: browseChoices.length,
    demoChoice: browseChoices.find((choice) => choice.label.includes('demo-repo')) ?? null
  }
  const browsedWorktree = resolveExplorerBrowseWorktree(
    pickedBrowseId,
    activeWorktreeId,
    repoWorktrees
  )
  const browsingOther = browsedWorktree !== null
  const handleBrowseWorktreePick = useCallback(
    (id: string) => {
      if (activeWorktreeId) {
        setBrowseFileExplorerWorktree(activeWorktreeId, id === HOME_BROWSE_WORKTREE_ID ? null : id)
      }
    },
    [activeWorktreeId]
  )
  return {
    browsedPath: explorerBrowseWorktreePath(browsedWorktree),
    browsingOther,
    browsedWorktreeId: browsedWorktree?.id ?? null,
    worktreeSwitcher:
      browseChoices.length > 1
        ? {
            choices: browseChoices,
            value: browsedWorktree?.id ?? HOME_BROWSE_WORKTREE_ID,
            onPick: handleBrowseWorktreePick
          }
        : null
  }
}
