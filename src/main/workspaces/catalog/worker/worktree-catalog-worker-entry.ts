import { parentPort } from 'node:worker_threads'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  buildKnownOrcaWorkspaceLayouts,
  toDetectedWorktree
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { preserveFolderUpgradeWorktreePathAsync } from '../folder-upgrade-worktree-path'
import { collapsePathEqualWorktreeRows } from '../path-equal-worktree-rows'
import type {
  BuildDetectedGitWorktreesRequest,
  BuildDetectedGitWorktreesResult,
  HostSetupOwnershipMeta,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

function needsDiscoveryBackfill(
  meta: WorktreeMeta | undefined,
  ownership: HostSetupOwnershipMeta
): boolean {
  if (!meta?.instanceId) {
    return true
  }
  const sameSetup =
    meta.projectHostSetupId === undefined ||
    meta.projectHostSetupId === ownership.projectHostSetupId
  return (
    (sameSetup && meta.projectId !== ownership.projectId) ||
    (sameSetup && meta.hostId === undefined && ownership.hostId !== undefined) ||
    (meta.projectHostSetupId === undefined && ownership.projectHostSetupId !== undefined)
  )
}

async function computeDetectedGitWorktrees(
  request: BuildDetectedGitWorktreesRequest
): Promise<BuildDetectedGitWorktreesResult> {
  const { repo, settings, gitWorktrees, metaById, hostSetupOwnership } = request
  const preserved = await preserveFolderUpgradeWorktreePathAsync(repo, gitWorktrees)
  const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
  const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
  const liveWorktrees = collapsePathEqualWorktreeRows(
    repo,
    preserved.filter((gitWorktree) => !gitWorktree.prunable || !!gitWorktree.removalError),
    (worktreeId) => metaById[worktreeId] !== undefined
  )
  const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...liveWorktrees.map((gitWorktree) => gitWorktree.path)],
    resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const backfillNeededIds: string[] = []
  const detected = liveWorktrees.map((gitWorktree) => {
    const worktreeId = composeWorktreeId(repo.id, gitWorktree.path)
    const meta = metaById[worktreeId]
    const row = toDetectedWorktree({
      repo,
      worktree: mergeWorktree(repo.id, gitWorktree, meta, repo.displayName),
      meta,
      settings,
      knownOrcaLayouts,
      isLegacyRepoForVisibility,
      worktreeVisibilitySourceMatcher
    })
    if (row.visible && needsDiscoveryBackfill(meta, hostSetupOwnership)) {
      backfillNeededIds.push(worktreeId)
    }
    return row
  })
  return {
    type: 'listing:buildDetectedGitResult',
    reqId: request.reqId,
    detected,
    backfillNeededIds
  }
}

const port = parentPort
if (port) {
  const send = (message: WorktreeCatalogWorkerResponse): void => port.postMessage(message)
  port.on('message', (request: BuildDetectedGitWorktreesRequest) => {
    if (request.type !== 'listing:buildDetectedGit') {
      return
    }
    void computeDetectedGitWorktrees(request)
      .then(send)
      .catch((error: unknown) =>
        send({
          type: 'listing:buildDetectedGitError',
          reqId: request.reqId,
          message: error instanceof Error ? error.message : String(error)
        })
      )
  })
}
