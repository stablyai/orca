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
import { MAX_KNOWN_WORKTREE_BATCH_REQUESTS } from '#shared/worktree/catalog/detected-worktree-provider-contract'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { DetectedWorktree } from '../../../../shared/worktree/types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { WORKTREE_ID_SEPARATOR } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { pruneWorkspaceCleanupScanSnapshots } from '../../../workspaces/cleanup/workspace-cleanup-scan-snapshot'
import { pruneWorkspaceSpaceAnalysisSnapshots } from '../../../workspaces/space-analysis/workspace-space-analysis-snapshot'
import { findExactRepoOwner } from '../../../workspaces/catalog/worktree-host-ownership'
import {
  buildDisconnectedDetectedWorktrees,
  listFolderRepoWorktrees
} from './folder-workspace-catalog'
import { listKnownLocalWorktrees } from './known-local-worktree-listing'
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

type HostMetaReader = (hostId: SshExecutionHostId, repoId: string) => Record<string, WorktreeMeta>

// Repo ids may contain `::`, so file each row under every prefix a repo-scoped read would match.
function groupWorktreeMetaByRepoPrefix(
  hostMeta: Record<string, WorktreeMeta>
): Map<string, Record<string, WorktreeMeta>> {
  const grouped = new Map<string, Record<string, WorktreeMeta>>()
  for (const worktreeId in hostMeta) {
    if (!Object.hasOwn(hostMeta, worktreeId)) {
      continue
    }
    const addTo = (repoId: string): void => {
      let bucket = grouped.get(repoId)
      if (!bucket) {
        bucket = {}
        grouped.set(repoId, bucket)
      }
      bucket[worktreeId] = hostMeta[worktreeId]!
    }
    let separatorAt = worktreeId.indexOf(WORKTREE_ID_SEPARATOR)
    if (separatorAt === -1) {
      addTo(worktreeId)
    }
    while (separatorAt !== -1) {
      addTo(worktreeId.slice(0, separatorAt))
      separatorAt = worktreeId.indexOf(
        WORKTREE_ID_SEPARATOR,
        separatorAt + WORKTREE_ID_SEPARATOR.length
      )
    }
  }
  return grouped
}

function listKnownWorktrees(
  store: WorktreeIpcContext['store'],
  args: ListKnownWorktreesForExecutionHostArgs,
  hostMetaFor: HostMetaReader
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
    const worktrees = listFolderRepoWorktrees(
      store,
      repo,
      true,
      hostMetaFor(requestedExecutionHostId, repo.id)
    )
    return worktrees ? complete(worktrees) : rejected()
  }
  const hostMeta = hostMetaFor(requestedExecutionHostId, repo.id)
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
      listKnownWorktrees(store, args, (hostId, repoId) =>
        readAllWorktreeMetaForHost(store, hostId, repoId)
      )
  )

  ipc.handle(
    'worktrees:listKnownForExecutionHosts',
    (_event, args: ListKnownWorktreesForExecutionHostsArgs): HostQualifiedKnownWorktreeResult[] => {
      const requests = Array.isArray(args?.requests) ? args.requests : []
      const admittedRequests = requests.slice(0, MAX_KNOWN_WORKTREE_BATCH_REQUESTS)
      const repoIdsByHost = new Map<string, Set<string>>()
      for (const request of admittedRequests) {
        const hostId = request?.executionHostId ?? 'ssh:'
        const repoIds = repoIdsByHost.get(hostId) ?? new Set<string>()
        repoIdsByHost.set(hostId, repoIds.add(request?.repoId ?? ''))
      }
      // One metadata pass per host and per refresh, not per repo; reads stay lazy so rejected requests cost nothing.
      const hostMetaByRepo = new Map<string, Map<string, Record<string, WorktreeMeta>>>()
      const hostMetaFor: HostMetaReader = (hostId, repoId) => {
        // A lone repo gains nothing from a host pass; its scoped read uses the warm index.
        if (repoIdsByHost.get(hostId)?.size === 1) {
          return readAllWorktreeMetaForHost(store, hostId, repoId)
        }
        let byRepo = hostMetaByRepo.get(hostId)
        if (!byRepo) {
          byRepo = groupWorktreeMetaByRepoPrefix(readAllWorktreeMetaForHost(store, hostId))
          hostMetaByRepo.set(hostId, byRepo)
        }
        return byRepo.get(repoId) ?? {}
      }
      const list = (
        request: ListKnownWorktreesForExecutionHostArgs
      ): HostQualifiedKnownWorktreeResult => {
        try {
          return listKnownWorktrees(store, request, hostMetaFor)
        } catch (err) {
          // One request with an ambiguous owner must not reject the whole batch.
          console.error('Failed to list known worktrees for request:', err)
          return {
            status: 'rejected',
            repoId: request?.repoId ?? '',
            executionHostId: request?.executionHostId ?? 'ssh:'
          }
        }
      }
      // Listing can write identities the snapshot lacks, so a repeated pair must reuse its first result.
      const resultByRequest = new Map<string, HostQualifiedKnownWorktreeResult>()
      const results = admittedRequests.map((request) => {
        const key = `${request?.repoId ?? ''}\0${request?.executionHostId ?? 'ssh:'}`
        const result = resultByRequest.get(key) ?? list(request)
        resultByRequest.set(key, result)
        return result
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
