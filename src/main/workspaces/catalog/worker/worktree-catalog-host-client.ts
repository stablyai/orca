import type {
  GitCommonHeadIdentityRead,
  WorktreeHeadIdentityCache
} from '../../../ipc/worktrees/creation/worktree-head-identity-reader'
import type { WorktreeHeadIdentityScope } from '../../../ipc/worktrees/creation/worktree-head-identity-scope'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RepoWorktreeRow } from '../../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import type {
  HostSetupOwnershipMeta,
  ProjectResolvedRepoInput,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'
import {
  allocateWorktreeCatalogReqId,
  hasLiveWorktreeCatalogWorker,
  onWorktreeCatalogResponse,
  onWorktreeCatalogWorkerExit,
  postToWorktreeCatalogWorker
} from './worktree-catalog-host-transport'

export {
  isWorktreeCatalogHostAvailable,
  setWorktreeCatalogWorkerSpawner,
  type WorktreeCatalogWorkerSpawner
} from './worktree-catalog-host-transport'
export {
  startHostedGitCommonPolling,
  startHostedGitCommonPrimaryPolling
} from './worktree-catalog-host-polling-client'
export {
  reportHostedFolderRepoGitUpgradeResult,
  setHostedFolderUpgradeMarkerListener,
  stopHostedFolderRepoGitUpgrade,
  syncHostedFolderRepoGitUpgrade
} from './worktree-catalog-host-folder-upgrade-client'

type Pending<T> = { resolve: (value: T) => void; reject: (error: Error) => void }
type DetectedGitResult = { detected: DetectedWorktree[]; backfillNeededIds: string[] }

const pendingHeadIdentity = new Map<number, Pending<GitCommonHeadIdentityRead>>()
const pendingDetectedGit = new Map<number, Pending<DetectedGitResult>>()
const pendingResolvedRows = new Map<number, Pending<RepoWorktreeRow[][]>>()

let nextCacheId = 1
const cacheIds = new WeakMap<WorktreeHeadIdentityCache, number>()
const cacheFinalizer = new FinalizationRegistry<number>((cacheId) => {
  if (hasLiveWorktreeCatalogWorker()) {
    postToWorktreeCatalogWorker({ type: 'headIdentity:disposeCache', cacheId })
  }
})

function rejectAll<T>(map: Map<number, Pending<T>>, error: Error): void {
  for (const [reqId, pending] of map) {
    map.delete(reqId)
    pending.reject(error)
  }
}

onWorktreeCatalogWorkerExit((error) => {
  rejectAll(pendingHeadIdentity, error)
  rejectAll(pendingDetectedGit, error)
  rejectAll(pendingResolvedRows, error)
})

onWorktreeCatalogResponse((response: WorktreeCatalogWorkerResponse) => {
  if (response.type === 'headIdentity:result') {
    const pending = pendingHeadIdentity.get(response.reqId)
    if (pending) {
      pendingHeadIdentity.delete(response.reqId)
      pending.resolve({
        identities: response.identities,
        complete: response.complete,
        headlessEntryKeys: new Set(response.headlessEntryKeys)
      })
    }
  } else if (response.type === 'headIdentity:error') {
    const pending = pendingHeadIdentity.get(response.reqId)
    if (pending) {
      pendingHeadIdentity.delete(response.reqId)
      pending.reject(new Error(response.message))
    }
  } else if (response.type === 'listing:buildDetectedGitResult') {
    const pending = pendingDetectedGit.get(response.reqId)
    if (pending) {
      pendingDetectedGit.delete(response.reqId)
      pending.resolve({
        detected: response.detected,
        backfillNeededIds: response.backfillNeededIds
      })
    }
  } else if (response.type === 'listing:buildDetectedGitError') {
    const pending = pendingDetectedGit.get(response.reqId)
    if (pending) {
      pendingDetectedGit.delete(response.reqId)
      pending.reject(new Error(response.message))
    }
  } else if (response.type === 'listing:projectResolvedRowsResult') {
    const pending = pendingResolvedRows.get(response.reqId)
    if (pending) {
      pendingResolvedRows.delete(response.reqId)
      pending.resolve(response.rowsByRepoIndex)
    }
  } else if (response.type === 'listing:projectResolvedRowsError') {
    const pending = pendingResolvedRows.get(response.reqId)
    if (pending) {
      pendingResolvedRows.delete(response.reqId)
      pending.reject(new Error(response.message))
    }
  }
})

export function readHostedGitCommonHeadIdentities(
  commonDirPath: string,
  cache: WorktreeHeadIdentityCache,
  scope: WorktreeHeadIdentityScope
): Promise<GitCommonHeadIdentityRead> {
  let cacheId = cacheIds.get(cache)
  if (cacheId === undefined) {
    cacheId = nextCacheId++
    cacheIds.set(cache, cacheId)
    cacheFinalizer.register(cache, cacheId)
  }
  const reqId = allocateWorktreeCatalogReqId()
  return new Promise<GitCommonHeadIdentityRead>((resolve, reject) => {
    pendingHeadIdentity.set(reqId, { resolve, reject })
    try {
      postToWorktreeCatalogWorker({
        type: 'headIdentity:read',
        reqId,
        cacheId,
        commonDirPath,
        scope: {
          all: scope.all,
          primary: scope.primary,
          listing: scope.listing,
          entryNames: [...scope.entryNames]
        }
      })
    } catch (error) {
      pendingHeadIdentity.delete(reqId)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function buildHostedDetectedGitWorktrees(params: {
  repo: Repo
  settings: GlobalSettings
  gitWorktrees: GitWorktreeInfo[]
  metaById: Record<string, WorktreeMeta>
  hostSetupOwnership: HostSetupOwnershipMeta
}): Promise<DetectedGitResult> {
  const reqId = allocateWorktreeCatalogReqId()
  return new Promise<DetectedGitResult>((resolve, reject) => {
    pendingDetectedGit.set(reqId, { resolve, reject })
    try {
      postToWorktreeCatalogWorker({ type: 'listing:buildDetectedGit', reqId, ...params })
    } catch (error) {
      pendingDetectedGit.delete(reqId)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function projectHostedResolvedWorktreeRows(params: {
  repos: ProjectResolvedRepoInput[]
  lineageById: Record<string, WorktreeLineage>
}): Promise<RepoWorktreeRow[][]> {
  const reqId = allocateWorktreeCatalogReqId()
  return new Promise<RepoWorktreeRow[][]>((resolve, reject) => {
    pendingResolvedRows.set(reqId, { resolve, reject })
    try {
      postToWorktreeCatalogWorker({ type: 'listing:projectResolvedRows', reqId, ...params })
    } catch (error) {
      pendingResolvedRows.delete(reqId)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}
