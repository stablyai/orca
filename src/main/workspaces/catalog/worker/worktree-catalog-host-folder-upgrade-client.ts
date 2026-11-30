import type {
  FolderUpgradeCandidate,
  FolderUpgradeOutcome,
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'
import {
  hasLiveWorktreeCatalogWorker,
  isWorktreeCatalogHostAvailable,
  onWorktreeCatalogResponse,
  onWorktreeCatalogWorkerExit,
  postToWorktreeCatalogWorker
} from './worktree-catalog-host-transport'

let folderUpgradeListener:
  | ((event: { repoId: string; path: string; signature: string }) => void)
  | null = null
let lastFolderUpgradeSync: Extract<
  WorktreeCatalogWorkerRequest,
  { type: 'folderUpgrade:sync' }
> | null = null

onWorktreeCatalogResponse((response: WorktreeCatalogWorkerResponse) => {
  if (response.type === 'folderUpgrade:markerDetected') {
    folderUpgradeListener?.({
      repoId: response.repoId,
      path: response.path,
      signature: response.signature
    })
  }
})

onWorktreeCatalogWorkerExit(() => {
  if (!isWorktreeCatalogHostAvailable() || !lastFolderUpgradeSync) {
    return
  }
  try {
    postToWorktreeCatalogWorker({ ...lastFolderUpgradeSync, wake: true })
  } catch (error) {
    console.warn(
      '[worktree-catalog-host] failed to replay folder upgrade watch:',
      error instanceof Error ? error.message : String(error)
    )
  }
})

export function setHostedFolderUpgradeMarkerListener(
  listener: ((event: { repoId: string; path: string; signature: string }) => void) | null
): void {
  folderUpgradeListener = listener
}

export function syncHostedFolderRepoGitUpgrade(params: {
  candidates: FolderUpgradeCandidate[]
  pollIntervalMs: number
  idlePollIntervalMs: number
  visible: boolean
  becameVisible?: boolean
  wake?: boolean
}): void {
  const message: Extract<WorktreeCatalogWorkerRequest, { type: 'folderUpgrade:sync' }> = {
    type: 'folderUpgrade:sync',
    ...params
  }
  lastFolderUpgradeSync = { ...message, becameVisible: false, wake: false }
  postToWorktreeCatalogWorker(message)
}

export function reportHostedFolderRepoGitUpgradeResult(
  repoId: string,
  path: string,
  signature: string,
  result: FolderUpgradeOutcome
): void {
  if (!hasLiveWorktreeCatalogWorker()) {
    return
  }
  postToWorktreeCatalogWorker({ type: 'folderUpgrade:result', repoId, path, signature, result })
}

export function stopHostedFolderRepoGitUpgrade(): void {
  lastFolderUpgradeSync = null
  folderUpgradeListener = null
  if (hasLiveWorktreeCatalogWorker()) {
    postToWorktreeCatalogWorker({ type: 'folderUpgrade:stop' })
  }
}
