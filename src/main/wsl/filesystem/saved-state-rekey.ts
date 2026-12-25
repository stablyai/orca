/**
 * The profile state of projects whose folders get other paths: each field that can name one is
 * re-keyed by wsl-drive-unc-identity-rewrite.ts. Pure; the caller writes the result.
 */
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  getRepoMainWorktreeId,
  splitWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../shared/worktree/id'
import { PTY_SESSION_ID_SEPARATOR } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  isWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { MARKDOWN_PREVIEW_ID_PREFIX } from '../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { withCrossStoreChildKey } from '../../../shared/worktree/lineage/cross-store-lineage-records'
import { WSL_DRIVE_UNC_STATE_DISPOSITIONS } from '../../../shared/wsl-move/wsl-drive-unc-state-dispositions'
import { wslMoveRepoPaths } from '../../../shared/wsl-move/wsl-move-repo-folders'
import { isLocalFolderWorkspace, isLocalRepo } from './wsl-drive-unc-project-scope'
import { withoutDiscoveryShadows } from './wsl-drive-unc-discovery-shadows'
import type { RekeyPathMap } from './rekey-path-map'
import {
  createWslDriveUncRewriter,
  mergeWslDriveUncKeyedEntries,
  rewriteWslDriveUncValue,
  type WslDriveUncRewriter
} from './wsl-drive-unc-identity-rewrite'

export type SavedStateRekey = {
  state: PersistedState
  /** Each converted worktree id, old to new, for the stores outside the profile. */
  worktreeIds: Map<string, string>
}

export type RekeyScope = { repoIds: readonly string[]; folderWorkspaceIds: readonly string[] }

export function rekeySavedState(
  saved: PersistedState,
  scope: RekeyScope,
  /** `folders`: the scope's own, as saved. */
  pathMap: (folders: readonly string[]) => RekeyPathMap
): SavedStateRekey {
  const { roots, worktreeIds } = collectRewriteRoots(saved, scope, pathMap)
  const state = withoutDiscoveryShadows(saved, worktreeIds)
  const rewriter = createWslDriveUncRewriter({
    repoIds: new Set(scope.repoIds),
    folderWorkspaceIds: new Set(scope.folderWorkspaceIds),
    paths: pathMap(roots)
  })
  const next: PersistedState = { ...state }
  for (const [field, disposition] of Object.entries(WSL_DRIVE_UNC_STATE_DISPOSITIONS)) {
    if (disposition === 'rewrite' && isStateField(field) && state[field] !== undefined) {
      Object.assign(next, { [field]: rewriteWslDriveUncValue(state[field], rewriter) })
    }
  }
  if (state.crossStoreLineageByChildKey) {
    next.crossStoreLineageByChildKey = withRewrittenChildKeys(
      state.crossStoreLineageByChildKey,
      rewriter
    )
  }
  next.worktreeMeta = withPriorIds(next.worktreeMeta, worktreeIds, (id) => [id])
  if (next.worktreeMetaByIdentity) {
    next.worktreeMetaByIdentity = withPriorIds(
      next.worktreeMetaByIdentity,
      worktreeIds,
      (id) =>
        next.worktreeIdentityAliases?.[composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, id)] ??
        []
    )
  }
  return { state: next, worktreeIds }
}

/** 'rewrite-child-key': the parent names a workspace in another store, so it is never mapped. */
function withRewrittenChildKeys(
  record: Record<string, unknown>,
  rewriter: WslDriveUncRewriter
): Record<string, unknown> {
  let changed = false
  const entries = new Map<string, { child: unknown; rekeyed: boolean }>()
  for (const [key, lineage] of Object.entries(record)) {
    const mapped = rewriter.identity(key)
    const rekeyed = mapped !== key && isWorkspaceKey(mapped)
    const nextKey = rekeyed ? mapped : key
    const entry = {
      child: rekeyed ? withCrossStoreChildKey(lineage, mapped) : lineage,
      rekeyed
    }
    changed ||= rekeyed
    const other = entries.get(nextKey)
    // A UNC key and its drive key with different records is a collision, as for any rewritten field.
    entries.set(nextKey, other ? mergeWslDriveUncKeyedEntries(nextKey, other, entry) : entry)
  }
  return changed
    ? Object.fromEntries([...entries].map(([key, entry]) => [key, entry.child]))
    : record
}

function isStateField(field: string): field is keyof PersistedState {
  return Object.hasOwn(WSL_DRIVE_UNC_STATE_DISPOSITIONS, field)
}

export function collectRewriteRoots(
  saved: PersistedState,
  scope: RekeyScope,
  pathMap: (folders: readonly string[]) => RekeyPathMap
): { roots: string[]; worktreeIds: Map<string, string> } {
  const repoIds = new Set(scope.repoIds)
  const folderWorkspaceIds = new Set(scope.folderWorkspaceIds)
  const roots = [
    ...saved.repos
      .filter((repo) => repoIds.has(repo.id) && isLocalRepo(repo))
      // Forgotten checkouts are not scope, but converting keeps them hidden under the new spelling.
      .flatMap((repo) => [...wslMoveRepoPaths(repo), ...(repo.forgottenWorktreePaths ?? [])]),
    ...saved.folderWorkspaces
      .filter(
        (folder) => folderWorkspaceIds.has(folder.id) && isLocalFolderWorkspace(saved, folder)
      )
      .map((folder) => folder.folderPath)
  ]
  const ids = createWslDriveUncRewriter({
    repoIds,
    folderWorkspaceIds,
    paths: pathMap(roots)
  })
  const worktreeIds = collectRewrittenWorktreeIds(saved, ids)
  // A worktree outside the repo's own folders is still the project's.
  return { roots: [...roots, ...[...worktreeIds.keys()].flatMap(worktreePathOf)], worktreeIds }
}

function collectRewrittenWorktreeIds(
  state: PersistedState,
  rewriter: WslDriveUncRewriter
): Map<string, string> {
  const ids = new Map<string, string>()
  const recorder: WslDriveUncRewriter = {
    identity: (value) => {
      const mapped = rewriter.identity(value)
      const id = bareWorktreeId(value)
      if (mapped !== value && id) {
        ids.set(id, rewriter.identity(id))
      }
      return value
    }
  }
  for (const [field, disposition] of Object.entries(WSL_DRIVE_UNC_STATE_DISPOSITIONS)) {
    if (disposition === 'rewrite' && isStateField(field)) {
      rewriteWslDriveUncValue(state[field], recorder)
    }
  }
  for (const childKey of Object.keys(state.crossStoreLineageByChildKey ?? {})) {
    recorder.identity(childKey)
  }
  for (const repo of state.repos.filter(isLocalRepo)) {
    recorder.identity(getRepoMainWorktreeId(repo))
  }
  return ids
}

/** The worktree id inside an owner key or a host-qualified one; null for any other string. */
export function bareWorktreeId(value: string): string | null {
  const local = `${LOCAL_EXECUTION_HOST_ID}|`
  const unqualified = value.startsWith(local) ? value.slice(local.length) : value
  const key = parseWorkspaceKey(unqualified)
  const id = key?.type === 'worktree' ? key.worktreeId : key ? null : unqualified
  return id &&
    splitWorktreeId(id) &&
    !id.includes(PTY_SESSION_ID_SEPARATOR) &&
    !id.startsWith('editor:') &&
    !id.startsWith(MARKDOWN_PREVIEW_ID_PREFIX)
    ? id
    : null
}

function worktreePathOf(worktreeId: string): string[] {
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  return parsed ? [parsed.worktreePath] : []
}

/** Appends each row's old id to `priorWorktreeIds`, so readers still holding it find the row. */
function withPriorIds(
  rows: Record<string, WorktreeMeta>,
  worktreeIds: ReadonlyMap<string, string>,
  keysOf: (newWorktreeId: string) => readonly string[]
): Record<string, WorktreeMeta> {
  let next = rows
  for (const [oldId, newId] of worktreeIds) {
    for (const key of keysOf(newId)) {
      const row = next[key]
      if (!row || row.priorWorktreeIds?.includes(oldId)) {
        continue
      }
      next = next === rows ? { ...rows } : next
      next[key] = { ...row, priorWorktreeIds: [...(row.priorWorktreeIds ?? []), oldId] }
    }
  }
  return next
}
