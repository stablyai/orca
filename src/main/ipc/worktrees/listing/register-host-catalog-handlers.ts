import {
  getRepoDialableSshTargetId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  ListKnownWorktreesForExecutionHostArgs,
  ListKnownWorktreesForExecutionHostsArgs,
  SshExecutionHostId,
  HostQualifiedKnownWorktreeResult,
  ForgetRemovedWorktreesForExecutionHostArgs,
  ForgetRemovedWorktreesForExecutionHostResult
} from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { MAX_KNOWN_WORKTREE_BATCH_REQUESTS } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree } from '../../../../shared/worktree/types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoIdFromWorktreeId
} from '../../../../shared/worktree/id'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { pruneWorkspaceCleanupScanSnapshots } from '../../../workspaces/cleanup/workspace-cleanup-scan-snapshot'
import { pruneWorkspaceSpaceAnalysisSnapshots } from '../../../workspaces/space-analysis/workspace-space-analysis-snapshot'
import { findExactRepoOwner } from '../../../workspaces/catalog/worktree-host-ownership'
import { hasConflictingStoredWorktreeOwner } from './worktree-host-ownership'
import {
  buildDisconnectedDetectedWorktrees,
  buildFolderDetectedWorktrees
} from './folder-workspace-catalog'
import { listKnownLocalWorktrees } from './known-local-worktree-listing'
import { getFolderWorkspaceRootId } from '../folder-workspace-model'
import {
  createSshWorktreeMetaIndexForRepo,
  listDisconnectedSshWorktrees
} from './ssh-worktree-fallback'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { readAllWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'

type KnownWorktreeSources = {
  hostMetaFor: (hostId: SshExecutionHostId, repoId: string) => Record<string, WorktreeMeta>
  allMeta: () => Record<string, WorktreeMeta>
}

function groupWorktreeMetaByRepo(
  hostMeta: Record<string, WorktreeMeta>
): Map<string, Record<string, WorktreeMeta>> {
  const grouped = new Map<string, Record<string, WorktreeMeta>>()
  for (const worktreeId in hostMeta) {
    if (!Object.hasOwn(hostMeta, worktreeId)) {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    let bucket = grouped.get(repoId)
    if (!bucket) {
      bucket = {}
      grouped.set(repoId, bucket)
    }
    bucket[worktreeId] = hostMeta[worktreeId]!
  }
  return grouped
}

function listKnownWorktrees(
  store: WorktreeIpcContext['store'],
  args: ListKnownWorktreesForExecutionHostArgs,
  sources: KnownWorktreeSources
): HostQualifiedKnownWorktreeResult {
  // Malformed requests return rejected; the inert ssh: fallback resolves no owner.
  const requestedRepoId = args?.repoId ?? ''
  const requestedExecutionHostId = args?.executionHostId ?? 'ssh:'
  const rejected = (): HostQualifiedKnownWorktreeResult => ({
    status: 'rejected',
    repoId: requestedRepoId,
    executionHostId: requestedExecutionHostId
  })
  const parsedHost = parseExecutionHostId(requestedExecutionHostId)
  if (parsedHost?.kind !== 'ssh') {
    return rejected()
  }
  // Exact-owner lookup already checks every candidate; avoid rehydrating the catalog twice.
  const repo = findExactRepoOwner(store, requestedRepoId, requestedExecutionHostId)
  if (!repo || getRepoDialableSshTargetId(repo) !== parsedHost.targetId) {
    return rejected()
  }
  const complete = (worktrees: DetectedWorktree[]): HostQualifiedKnownWorktreeResult => ({
    status: 'complete',
    repoId: repo.id,
    executionHostId: requestedExecutionHostId,
    result: {
      repoId: repo.id,
      authoritative: false,
      source: 'metadata-fallback',
      worktrees
    }
  })
  // Folder instance suffixes require the folder builder rather than Git path synthesis.
  if (isFolderRepo(repo)) {
    const rootId = getFolderWorkspaceRootId(repo)
    const instancePrefix = `${rootId}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
    const folderWorkspaceIds: string[] = []
    const allWorktreeMeta = sources.allMeta()
    for (const worktreeId in allWorktreeMeta) {
      if (
        (worktreeId === rootId || worktreeId.startsWith(instancePrefix)) &&
        Object.hasOwn(allWorktreeMeta, worktreeId)
      ) {
        folderWorkspaceIds.push(worktreeId)
      }
    }
    return hasConflictingStoredWorktreeOwner(store, repo, folderWorkspaceIds)
      ? rejected()
      : complete(
          projectWorktreeLineageWithHostPeers(
            store,
            repo,
            buildFolderDetectedWorktrees(
              store,
              repo,
              true,
              sources.hostMetaFor(requestedExecutionHostId, repo.id)
            )
          )
        )
  }
  const hostMeta = sources.hostMetaFor(requestedExecutionHostId, repo.id)
  const metaIndex = createSshWorktreeMetaIndexForRepo(hostMeta, repo.id)
  return complete(
    buildDisconnectedDetectedWorktrees(
      store,
      repo,
      listDisconnectedSshWorktrees(store, repo, metaIndex),
      { hostMeta }
    )
  )
}

export function registerHostCatalogHandlers(
  context: Pick<WorktreeIpcContext, 'store'>,
  ipc: IpcHandleRegistrar
): void {
  const { store } = context

  ipc.handle('worktrees:listKnownLocal', (_event, args: { repoIds: string[] }) =>
    listKnownLocalWorktrees(store, args.repoIds)
  )

  ipc.handle(
    'worktrees:listKnownForExecutionHost',
    (_event, args: ListKnownWorktreesForExecutionHostArgs): HostQualifiedKnownWorktreeResult =>
      listKnownWorktrees(store, args, {
        hostMetaFor: (hostId, repoId) => readAllWorktreeMetaForHost(store, hostId, repoId),
        allMeta: () => store.getAllWorktreeMeta()
      })
  )

  ipc.handle(
    'worktrees:listKnownForExecutionHosts',
    (_event, args: ListKnownWorktreesForExecutionHostsArgs): HostQualifiedKnownWorktreeResult[] => {
      const requests = Array.isArray(args?.requests) ? args.requests : []
      // One metadata pass per host and per refresh, not per repo; sources stay lazy so rejected requests cost nothing.
      const hostMetaByRepo = new Map<string, Map<string, Record<string, WorktreeMeta>>>()
      let allMeta: Record<string, WorktreeMeta> | undefined
      const sources: KnownWorktreeSources = {
        hostMetaFor: (hostId, repoId) => {
          let byRepo = hostMetaByRepo.get(hostId)
          if (!byRepo) {
            byRepo = groupWorktreeMetaByRepo(readAllWorktreeMetaForHost(store, hostId))
            hostMetaByRepo.set(hostId, byRepo)
          }
          return byRepo.get(repoId) ?? {}
        },
        allMeta: () => (allMeta ??= store.getAllWorktreeMeta())
      }
      const results: HostQualifiedKnownWorktreeResult[] = requests
        .slice(0, MAX_KNOWN_WORKTREE_BATCH_REQUESTS)
        .map((request) => {
          try {
            return listKnownWorktrees(store, request, sources)
          } catch (err) {
            // One request with an ambiguous owner must not reject the whole batch.
            console.error('Failed to list known worktrees for request:', err)
            return {
              status: 'rejected',
              repoId: request?.repoId ?? '',
              executionHostId: request?.executionHostId ?? 'ssh:'
            }
          }
        })
      for (const request of requests.slice(MAX_KNOWN_WORKTREE_BATCH_REQUESTS)) {
        results.push({
          status: 'rejected',
          repoId: request?.repoId ?? '',
          executionHostId: request?.executionHostId ?? 'ssh:'
        })
      }
      return results
    }
  )

  ipc.handle(
    'worktrees:forgetRemovedForExecutionHost',
    (
      _event,
      args: ForgetRemovedWorktreesForExecutionHostArgs
    ): ForgetRemovedWorktreesForExecutionHostResult => {
      const nothingForgotten: ForgetRemovedWorktreesForExecutionHostResult = {
        forgottenWorktreeIds: []
      }
      const requestedExecutionHostId = args?.executionHostId ?? 'ssh:'
      const worktreeIds = Array.isArray(args?.worktreeIds) ? args.worktreeIds : []
      const parsedHost = parseExecutionHostId(requestedExecutionHostId)
      // SSH/runtime rows bypass local stale GC; authoritative host scans must retire them.
      if (
        (parsedHost?.kind !== 'ssh' && parsedHost?.kind !== 'runtime') ||
        worktreeIds.length === 0
      ) {
        return nothingForgotten
      }
      // Exact-owner lookup rejects contradictory runtime/connection ownership before destructive work.
      const repo = findExactRepoOwner(store, args?.repoId ?? '', requestedExecutionHostId)
      if (!repo || (parsedHost.kind === 'ssh' && repo.connectionId !== parsedHost.targetId)) {
        return nothingForgotten
      }
      // Folder metadata is the workspace itself; a remote filesystem scan cannot prove it removed.
      if (isFolderRepo(repo)) {
        return nothingForgotten
      }
      const allMeta = readAllWorktreeMetaForHost(store, requestedExecutionHostId)
      const forgottenWorktreeIds: string[] = []
      const targetsToRemove: HostWorktreeTarget[] = []
      for (const worktreeId of worktreeIds) {
        const meta = typeof worktreeId === 'string' ? allMeta[worktreeId] : undefined
        if (!meta || getRepoIdFromWorktreeId(worktreeId) !== repo.id) {
          continue
        }
        // Legacy unhosted rows belong to the sole owner; foreign rows require their own host's scan.
        if (meta.hostId && meta.hostId !== requestedExecutionHostId) {
          continue
        }
        targetsToRemove.push(
          hostWorktreeTarget({ id: worktreeId, hostId: requestedExecutionHostId })
        )
        forgottenWorktreeIds.push(worktreeId)
      }
      if (targetsToRemove.length > 0) {
        store.parts.metadata.removeWorktreeMetaBatch(targetsToRemove)
        for (const worktreeId of forgottenWorktreeIds) {
          // Off-host rows bypass local GC, so this removal must also retire persisted agent status.
          agentHookServer.dropStatusEntriesForRemovedWorktree(worktreeId, parsedHost.id)
        }
        const snapshotDirectory = store.getProfileStorageDirectory()
        const targets = forgottenWorktreeIds.map((worktreeId) => ({
          worktreeId,
          executionHostId: requestedExecutionHostId
        }))
        void pruneWorkspaceCleanupScanSnapshots(snapshotDirectory, targets)
        void pruneWorkspaceSpaceAnalysisSnapshots(snapshotDirectory, targets)
      }
      return { forgottenWorktreeIds }
    }
  )
}
