import { parentPort } from 'node:worker_threads'
import { signalHostedUtilityWorkerLoaded } from '../../../worker-threads/worker-send-ledger'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { automaticWorktreeDisplayName } from '../../../../shared/worktree/metadata/display-name-provenance'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  areRuntimePathsEqual,
  buildKnownTopoWorkspaceLayouts,
  classifyWorktreeOwnership
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import { preserveFolderUpgradeWorktreePathAsync } from '../folder-upgrade-worktree-path'
import { collapsePathEqualWorktreeRows } from '../path-equal-worktree-rows'
import {
  MAX_CACHED_IMPORTED_PATH_REPOS,
  META_FLAG_EXISTS,
  META_FLAG_LINEAGE_ADOPTED,
  META_FLAG_STRONG_TOPO,
  setBoundedLruEntry,
  type BuildDetectedGitWorktreesRequest,
  type ComputedDetectedGitWorktreeRow,
  type WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

/** Keeps revision-keyed imported paths in memory so WeakMap normalization caches survive IPC cloning. */
export function createWorktreeCatalogWorkerProcessor() {
  const importedPathsCache = new Map<string, { revision: number; paths: readonly string[] }>()

  const process = async (
    request: BuildDetectedGitWorktreesRequest
  ): Promise<WorktreeCatalogWorkerResponse> => {
    // Resolve synchronously before any await so FIFO replace/cached messages stay ordered.
    const sync = request.importedPaths
    let importedPaths: readonly string[] | undefined
    if (sync.kind === 'empty') {
      importedPathsCache.delete(sync.cacheKey)
    } else if (sync.kind === 'replace') {
      const next = { revision: sync.revision, paths: sync.paths }
      setBoundedLruEntry(importedPathsCache, sync.cacheKey, next, MAX_CACHED_IMPORTED_PATH_REPOS)
      importedPaths = sync.paths
    } else {
      const hit = importedPathsCache.get(sync.cacheKey)
      if (!hit || hit.revision !== sync.revision) {
        return {
          type: 'listing:buildDetectedGitError',
          reqId: request.reqId,
          message: 'Imported external worktree paths cache miss',
          code: 'IMPORTED_PATHS_CACHE_MISS'
        }
      }
      setBoundedLruEntry(importedPathsCache, sync.cacheKey, hit, MAX_CACHED_IMPORTED_PATH_REPOS)
      importedPaths = hit.paths
    }
    const { repo, settings, gitWorktrees, metaFlagsById } = request
    const nonPrunable = (await preserveFolderUpgradeWorktreePathAsync(repo, gitWorktrees)).filter(
      (w) => !w.prunable || !!w.removalError
    )
    const liveWorktrees = collapsePathEqualWorktreeRows(
      repo,
      nonPrunable,
      (id) => ((metaFlagsById[id] ?? 0) & META_FLAG_EXISTS) !== 0
    )
    const knownTopoLayouts = buildKnownTopoWorkspaceLayouts(settings, repo)
    const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
    const sourceMatcher = createWorktreeVisibilitySourceMatcher(
      [repo.path, ...liveWorktrees.map((w) => w.path)],
      resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
      resolveConfiguredWorktreeBasePaths(repo)
    )
    const { displayName: projectName } = repo
    const rows: ComputedDetectedGitWorktreeRow[] = liveWorktrees.map((gitWorktree) => {
      const { branch, path } = gitWorktree
      const id = composeWorktreeId(repo.id, path)
      const visibilitySource = sourceMatcher(path)
      const ownership = classifyWorktreeOwnership({
        repo,
        worktree: gitWorktree,
        hasStrongTopoMeta: ((metaFlagsById[id] ?? 0) & META_FLAG_STRONG_TOPO) !== 0,
        settings,
        knownTopoLayouts,
        visibilitySource
      })
      const selectedCheckout = areRuntimePathsEqual(path, repo.path)
      return {
        id,
        gitWorktree,
        ownership,
        selectedCheckout,
        visible: shouldShowWorktree({
          worktree: gitWorktree,
          ownership,
          repo,
          isLegacyRepoForVisibility,
          isSelectedCheckout: selectedCheckout,
          importedExternalWorktreePaths: importedPaths,
          visibilityDefaults: settings.worktreeVisibilityDefaults,
          visibilitySource,
          isLineageAdopted: ((metaFlagsById[id] ?? 0) & META_FLAG_LINEAGE_ADOPTED) !== 0
        }),
        ...(visibilitySource ? { visibilitySource } : {}),
        branchShort: branch.replace(/^refs\/heads\//, ''),
        automaticDisplayName: automaticWorktreeDisplayName({ branch, projectName, path })
      }
    })
    return {
      type: 'listing:buildDetectedGitResult',
      reqId: request.reqId,
      rows,
      collapsedDuplicates: liveWorktrees.length !== nonPrunable.length
    }
  }
  return { process }
}

if (parentPort) {
  const port = parentPort
  const processor = createWorktreeCatalogWorkerProcessor()
  const send = (message: WorktreeCatalogWorkerResponse): void => port.postMessage(message)
  port.on('message', (request: BuildDetectedGitWorktreesRequest) => {
    if (request.type !== 'listing:buildDetectedGit') {
      return
    }
    const onError = (error: unknown) =>
      send({
        type: 'listing:buildDetectedGitError',
        reqId: request.reqId,
        message: error instanceof Error ? error.message : String(error)
      })
    void processor.process(request).then(send, onError)
  })
  signalHostedUtilityWorkerLoaded()
}
