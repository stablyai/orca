import { isDrivePath } from '../../../../shared/file-access/host-browse-paths'
import {
  composeWorktreeId,
  splitWorktreeId,
  worktreeIdentityKey
} from '../../../../shared/worktree/id'
import { windowsDriveSeparatorKey } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { WorkspaceMetadataCursor } from '../../../../shared/worktree/metadata/workspace-metadata-set'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WitnessedRuntimeWorktreeScan } from './runtime-witnessed-worktree-scan'
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForHost
} from '../../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'

export function readRuntimeWorktreeMetadata(
  store: RuntimeStore,
  repo: Repo,
  worktreeId: string,
  repoOwnerCount?: number
): WorktreeMeta | undefined {
  return (
    readWorktreeMetaForHost(store, worktreeId, getRepoExecutionHostId(repo)) ??
    getRepoOwnedWorktreeMeta(
      repo,
      worktreeId,
      store.getAllWorktreeMeta(),
      repoOwnerCount ?? store.getRepos().filter((row) => row.id === repo.id).length
    )
  )
}

// Only a one-to-one spelling change can supply a missing row, never replace an exact match.
function observedAliases(
  repo: Repo,
  scan: WitnessedRuntimeWorktreeScan,
  metadata: Record<string, WorktreeMeta>
): Map<string, string | null> {
  const aliases = new Map<string, string | null>()
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return aliases
  }
  const keyOf = (id: string, path: string) => {
    if (isDrivePath(path)) {
      return windowsDriveSeparatorKey(id)
    }
    return process.platform === 'darwin' ? worktreeIdentityKey(id) : undefined
  }
  const listed = new Map<string, string | null>()
  for (const { path } of scan.worktrees) {
    const id = composeWorktreeId(repo.id, path)
    const key = keyOf(id, path)
    if (key) {
      listed.set(key, listed.has(key) ? null : id)
    }
  }
  if (!listed.size) {
    return aliases
  }
  const kept = repo.folderUpgradeGitRootPath ? composeWorktreeId(repo.id, repo.path) : null
  for (const id of Object.keys(metadata)) {
    const key = keyOf(id, splitWorktreeId(id)?.worktreePath ?? '')
    const target = key && listed.get(key)
    if (target && target !== id && id !== kept && !metadata[target]) {
      aliases.set(target, aliases.has(target) ? null : id)
    }
  }
  return aliases
}

/**
 * The metadata a listing reads, with the store's workspaceMetadata cursor taken in the same turn, so
 * clients can tell which published metadata records the listing includes.
 */
export function readRuntimeListingMetadata(
  store: RuntimeStore,
  repo: Repo,
  // An authoritative scan first re-keys metadata saved under another Unicode spelling of its paths.
  scan?: WitnessedRuntimeWorktreeScan,
  observationOnly = false
): {
  repoOwnerCount: number
  workspaceMetadata: WorkspaceMetadataCursor | undefined
  // The repo-owned metadata row for a worktree id, from this same read.
  ownedMeta: (worktreeId: string) => WorktreeMeta | undefined
} {
  // Recheck authority: the scan's metadata prune may have awaited since `superseded` was fixed.
  const current = scan?.ok && !scan.superseded && scan.authorityCurrent() ? scan : undefined
  if (current && !observationOnly) {
    adoptUnicodeVariantWorktreeMeta(store, repo, current.worktrees)
  }
  const workspaceMetadata = store.getWorkspaceMetadataCursor?.()
  // A direct getWorktreeMetaForHost may upgrade legacy metadata on disk.
  const metaById = observationOnly
    ? readAllWorktreeMetaForRepo(store, repo)
    : store.getAllWorktreeMeta()
  const aliases = observationOnly && current ? observedAliases(repo, current, metaById) : undefined
  const repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
  return {
    repoOwnerCount,
    workspaceMetadata,
    ownedMeta: (id) => {
      if (scan && !observationOnly) {
        const exact = readWorktreeMetaForHost(store, id, getRepoExecutionHostId(repo))
        if (exact) {
          return exact
        }
      }
      return getRepoOwnedWorktreeMeta(repo, aliases?.get(id) ?? id, metaById, repoOwnerCount)
    }
  }
}
