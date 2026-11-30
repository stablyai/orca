import type { BrowserWindow } from 'electron'
import type { Store } from '../../../persistence/loading-store/store'
import type { WorktreePollerWindowVisibility } from '../creation/worktree-base-directory-poller'
import { isFolderRepoGitUpgradeCandidate } from './lazy-folder-repo-git-upgrade'
import {
  reportHostedFolderRepoGitUpgradeResult,
  setHostedFolderUpgradeMarkerListener,
  stopHostedFolderRepoGitUpgrade,
  syncHostedFolderRepoGitUpgrade
} from '../../../workspaces/catalog/worker/worktree-catalog-host-client'

export type HostedFolderUpgradeBridge = {
  sync: (options?: { becameVisible?: boolean; wake?: boolean }) => void
  stop: () => void
}

export function startHostedFolderRepoGitUpgradeBridge(params: {
  getStore: () => Store
  getMainWindow: () => BrowserWindow
  visibility: WorktreePollerWindowVisibility
  pollIntervalMs: number
  idlePollIntervalMs: number
  onUpgrade: (repoId: string) => Promise<'upgraded' | 'blocked' | 'untrusted' | 'rejected'>
  onFallback: () => void
}): HostedFolderUpgradeBridge {
  let disposed = false
  let active = true
  const readCandidates = (): { repoId: string; path: string }[] => {
    const win = params.getMainWindow()
    if (disposed || win.isDestroyed()) {
      return []
    }
    return params
      .getStore()
      .getRepos()
      .filter(isFolderRepoGitUpgradeCandidate)
      .map((repo) => ({ repoId: repo.id, path: repo.path }))
  }
  const sync = (options: { becameVisible?: boolean; wake?: boolean } = {}): void => {
    if (disposed || !active) {
      return
    }
    try {
      syncHostedFolderRepoGitUpgrade({
        candidates: readCandidates(),
        pollIntervalMs: params.pollIntervalMs,
        idlePollIntervalMs: params.idlePollIntervalMs,
        visible: params.visibility.isWindowVisible(),
        ...options
      })
    } catch (error) {
      console.warn(
        '[worktree-catalog] folder upgrade watch host unavailable; falling back in-process:',
        error instanceof Error ? error.message : String(error)
      )
      active = false
      setHostedFolderUpgradeMarkerListener(null)
      params.onFallback()
    }
  }
  setHostedFolderUpgradeMarkerListener(({ repoId, path, signature }) => {
    if (disposed || !active) {
      return
    }
    void params.onUpgrade(repoId).then((result) => {
      if (disposed || !active) {
        return
      }
      reportHostedFolderRepoGitUpgradeResult(repoId, path, signature, result)
      if (result === 'upgraded') {
        sync()
      }
    })
  })
  const unsubscribeVisible = params.visibility.onWindowBecameVisible(() =>
    sync({ becameVisible: true })
  )
  const unsubscribeHidden = params.visibility.onWindowHidden?.(() => sync())
  sync({ wake: true })
  return {
    sync,
    stop: () => {
      if (disposed) {
        return
      }
      disposed = true
      active = false
      stopHostedFolderRepoGitUpgrade()
      unsubscribeVisible()
      unsubscribeHidden?.()
    }
  }
}
