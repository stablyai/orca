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
  postToWorktreeCatalogWorker,
  registerWorktreeCatalogRpc,
  rejectWorktreeCatalogRpc,
  resolveWorktreeCatalogRpc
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

let nextCacheId = 1
const cacheIds = new WeakMap<WorktreeHeadIdentityCache, number>()
const cacheFinalizer = new FinalizationRegistry<number>((cacheId) => {
  if (hasLiveWorktreeCatalogWorker()) {
    postToWorktreeCatalogWorker({ type: 'headIdentity:disposeCache', cacheId })
  }
})

function handleRpcResponse(response: WorktreeCatalogWorkerResponse): void {
  switch (response.type) {
    case 'headIdentity:result':
      resolveWorktreeCatalogRpc<GitCommonHeadIdentityRead>(response.reqId, {
        identities: response.identities,
        complete: response.complete,
        headlessEntryKeys: new Set(response.headlessEntryKeys)
      })
      break
    case 'headIdentity:error':
      rejectWorktreeCatalogRpc(response.reqId, new Error(response.message))
      break
    case 'listing:buildDetectedGitResult':
      resolveWorktreeCatalogRpc(response.reqId, {
        detected: response.detected,
        backfillNeededIds: response.backfillNeededIds
      })
      break
    case 'listing:buildDetectedGitError':
      rejectWorktreeCatalogRpc(response.reqId, new Error(response.message))
      break
    case 'listing:projectResolvedRowsResult':
      resolveWorktreeCatalogRpc(response.reqId, response.rowsByRepoIndex)
      break
    case 'listing:projectResolvedRowsError':
      rejectWorktreeCatalogRpc(response.reqId, new Error(response.message))
      break
    default:
      break
  }
}

onWorktreeCatalogResponse(handleRpcResponse)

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
  const promise = registerWorktreeCatalogRpc<GitCommonHeadIdentityRead>(reqId)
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
    rejectWorktreeCatalogRpc(reqId, error instanceof Error ? error : new Error(String(error)))
  }
  return promise
}

export function buildHostedDetectedGitWorktrees(params: {
  repo: Repo
  settings: GlobalSettings
  gitWorktrees: GitWorktreeInfo[]
  metaById: Record<string, WorktreeMeta>
  hostSetupOwnership: HostSetupOwnershipMeta
}): Promise<{ detected: DetectedWorktree[]; backfillNeededIds: string[] }> {
  const reqId = allocateWorktreeCatalogReqId()
  const promise = registerWorktreeCatalogRpc<{
    detected: DetectedWorktree[]
    backfillNeededIds: string[]
  }>(reqId)
  try {
    postToWorktreeCatalogWorker({ type: 'listing:buildDetectedGit', reqId, ...params })
  } catch (error) {
    rejectWorktreeCatalogRpc(reqId, error instanceof Error ? error : new Error(String(error)))
  }
  return promise
}

export function projectHostedResolvedWorktreeRows(params: {
  repos: ProjectResolvedRepoInput[]
  lineageById: Record<string, WorktreeLineage>
}): Promise<RepoWorktreeRow[][]> {
  const reqId = allocateWorktreeCatalogReqId()
  const promise = registerWorktreeCatalogRpc<RepoWorktreeRow[][]>(reqId)
  try {
    postToWorktreeCatalogWorker({ type: 'listing:projectResolvedRows', reqId, ...params })
  } catch (error) {
    rejectWorktreeCatalogRpc(reqId, error instanceof Error ? error : new Error(String(error)))
  }
  return promise
}
