import { isDeepStrictEqual } from 'node:util'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { isFolderRepo, isGitRepoKind } from '../../../shared/repository/repo-kind'
import {
  composeWorktreeId,
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  splitWorktreeId
} from '../../../shared/worktree/id'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForRepo,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { windowsDriveSeparatorKey } from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { worktreeRetentionIdComparisonKey } from './worktree-retention-path-comparison'

type AdoptStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
  setWorktreeMeta?: Store['setWorktreeMeta']
  getWorkspaceSession?: Store['getWorkspaceSession']
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/
// The base keeps its instance id (its lineage) and its place in the list; old ids merge (bothPriorIds).
const BASE_ONLY_FIELDS = new Set(['instanceId', 'sortOrder', 'priorWorktreeIds'])
// What desktop discovery backfills onto a listed checkout without metadata (worktree-discovery-metadata),
// plus the old id an earlier move in this pass stamps on it.
const BACKFILL_FIELDS = new Set([
  'lastActivityAt',
  'priorWorktreeIds',
  'instanceId',
  'hostId',
  'projectId',
  'projectHostSetupId',
  'sortOrder'
])

// Before #57602 WSL and Windows Git spelled one drive checkout differently; each repo is checked once per process.
const checkedByStore = new WeakMap<AdoptStore, Set<string>>()

let defaults: Readonly<Record<string, unknown>> | undefined

/** Fields set away from their write default. */
function savedFields(meta: Partial<WorktreeMeta>): [string, unknown][] {
  defaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh = defaults
  return Object.entries(meta).filter(
    ([field, value]) => value !== undefined && !isDeepStrictEqual(value, fresh[field])
  )
}

/** Only what discovery writes for a checkout nobody has named, commented on or linked. */
function isBackfillOnly(meta: Partial<WorktreeMeta>): boolean {
  return savedFields(meta).every(([field]) => BACKFILL_FIELDS.has(field))
}

/** The winner's values that differ from the loser's, for a loser that must stay where it is. */
function newerValues(
  loser: Partial<WorktreeMeta>,
  winner: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const current: Readonly<Record<string, unknown>> = loser
  return Object.fromEntries(
    Object.entries(winner).filter(
      ([field, value]) =>
        value !== undefined &&
        !BASE_ONLY_FIELDS.has(field) &&
        !isDeepStrictEqual(value, current[field])
    )
  )
}

/** Both rows' old ids for the row that survives: orphan reconcile and history GC match them exactly. */
function bothPriorIds(
  survivor: Partial<WorktreeMeta>,
  other: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const own = survivor.priorWorktreeIds ?? []
  const ids = [...new Set([...own, ...(other.priorWorktreeIds ?? [])])]
  return ids.length > own.length ? { priorWorktreeIds: ids } : {}
}

/** The loser's fields the winner does not have at all; an explicit value, even a default, stands. */
function absentFields(
  winner: Partial<WorktreeMeta>,
  loser: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const present: Readonly<Record<string, unknown>> = winner
  return Object.fromEntries(
    Object.entries(loser).filter(
      ([field, value]) =>
        value !== undefined && !BASE_ONLY_FIELDS.has(field) && present[field] === undefined
    )
  )
}

/**
 * Re-key metadata saved under `C:\…` (WSL Git listings, and the main checkout's repo.path
 * spelling) to the `C:/…` id every listing now uses, moving its sessions and lineage too. When
 * both entries hold metadata, newer work wins (a tie keeps the listed entry; a discovery backfill
 * is never work) and only fields the winner lacks entirely fill in. Different drives never match.
 */
export function adoptWindowsSeparatorWorktreeMeta(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  let checked = checkedByStore.get(store)
  if (!checked) {
    checked = new Set()
    checkedByStore.set(store, checked)
  }
  if (checked.has(repo.id)) {
    return false
  }
  const adopted = adoptListedSpellings(store, repo, gitWorktrees, (id) =>
    worktreeRetentionIdComparisonKey(id, 'win32')
  )
  checked.add(repo.id)
  return adopted
}

/** Before any window hydrates sessions: a session the renderer opened under the `C:/` id first
 *  would make the listing-time move refuse and strand the old tabs (#57602 upgrade QA). Re-keys
 *  each stored local `repo::C:\…` id to the `C:/…` id every listing now uses; an upgraded
 *  folder's main checkout keeps repo.path's spelling, as its listing does. */
export function rekeyStoredWindowsSeparatorWorktreeIds(
  store: AdoptStore & { getRepos: () => Repo[] }
): Map<string, string> {
  const moved = new Map<string, string>()
  for (const repo of store.getRepos()) {
    // Only ids a local Git listing mints; folder projects and remote hosts key their own way.
    if (
      !store.adoptWorktreeIdentity ||
      !isGitRepoKind(repo) ||
      getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
    ) {
      continue
    }
    const keptPathId = repo.folderUpgradeGitRootPath ? composeWorktreeId(repo.id, repo.path) : null
    const sessionIds = sessionWorktreeIdsForRepo(store, repo.id)
    const stored = new Set([...Object.keys(readAllWorktreeMetaForRepo(store, repo)), ...sessionIds])
    const listed = [...stored].flatMap((id) => {
      const path = splitWorktreeId(id)?.worktreePath ?? ''
      return id !== keptPathId &&
        !id.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) &&
        /^[A-Za-z]:\\/.test(path)
        ? [{ path: path.replace(/\\/g, '/') }]
        : []
    })
    if (listed.length > 0) {
      const before = moved.size
      // No Git listing backs these ids, so only the separator may differ: a case-sensitive folder
      // can hold two checkouts whose paths differ only by case or Unicode form.
      adoptListedSpellings(store, repo, listed, windowsDriveSeparatorKey, moved, sessionIds)
      // One line per repo with old ids, so a support log shows whether the re-key ran at all.
      console.info(
        `[worktrees] startup re-key for repo ${repo.id}: moved ${moved.size - before} of ${listed.length} C:\\ id(s)`
      )
    }
  }
  return moved
}

/** Ids the saved session holds tabs under, which can exist without a metadata row. */
function sessionWorktreeIdsForRepo(store: AdoptStore, repoId: string): string[] {
  const session = store.getWorkspaceSession?.()
  const prefix = composeWorktreeId(repoId, '')
  const ids = new Set<string>()
  for (const record of [session?.tabsByWorktree, session?.unifiedTabs, session?.tabGroups]) {
    for (const id of Object.keys(record ?? {})) {
      if (id.startsWith(prefix)) {
        ids.add(id)
      }
    }
  }
  return [...ids]
}

function adoptListedSpellings(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  /** Which spellings name one checkout; null for an id that names none. */
  comparisonKey: (worktreeId: string) => string | null,
  /** Startup only, before any renderer holds sessions: a live renderer's next write would drop merged tabs. */
  moved?: Map<string, string>,
  /** Ids holding tabs but no metadata row (#57602 QA); they move like any other old id. */
  sessionOnlyIds: readonly string[] = []
): boolean {
  if (!store.adoptWorktreeIdentity) {
    return false
  }
  // Comparison key -> the one listed id; null when Git lists two spellings of one path.
  const listedByKey = new Map<string, string | null>()
  for (const { path } of gitWorktrees) {
    const id = composeWorktreeId(repo.id, path)
    const key = comparisonKey(id)
    if (key) {
      listedByKey.set(key, listedByKey.has(key) && listedByKey.get(key) !== id ? null : id)
    }
  }
  const allMeta = readAllWorktreeMetaForRepo(store, repo)
  // Listed ids whose row an earlier move in this pass wrote; only those are read again.
  const written = new Set<string>()
  const rowNow = (id: string): WorktreeMeta | undefined =>
    !written.has(id)
      ? allMeta[id]
      : store.getWorktreeMetaForHost
        ? readWorktreeMetaForRepo(store, id, repo)
        : readAllWorktreeMetaForRepo(store, repo)[id]
  const candidates: [string, WorktreeMeta | undefined][] = [
    ...Object.entries(allMeta),
    ...sessionOnlyIds
      .filter((id) => !(id in allMeta))
      .map((id): [string, WorktreeMeta | undefined] => [id, undefined])
  ]
  let adopted = false
  for (const [staleId, staleRow] of candidates) {
    const staleMeta: Partial<WorktreeMeta> = staleRow ?? {}
    const path = splitWorktreeId(staleId)?.worktreePath ?? ''
    const key = WINDOWS_DRIVE_PATH.test(path) ? comparisonKey(staleId) : null
    const listedId = key ? listedByKey.get(key) : null
    if (!listedId || listedId === staleId) {
      continue
    }
    const staleTarget = hostWorktreeTargetForRepo(staleId, repo)
    const kept = rowNow(listedId)
    // Newer work wins; a tie keeps the listed entry; a discovery backfill is never work, so it
    // never beats a row holding work, whichever side it is on.
    const keptWins =
      !!kept &&
      !isBackfillOnly(kept) &&
      (isBackfillOnly(staleMeta) || (kept.lastActivityAt ?? 0) >= (staleMeta.lastActivityAt ?? 0))
    const onRefused = moved
      ? (reason: string) =>
          console.warn(`[worktrees] startup re-key left ${staleId} in place: ${reason}`)
      : undefined
    if (kept && keptWins && moved) {
      // Startup: the listed entry's values win, but the old entry's tabs and sessions must still
      // move. Write the winner's values onto the old entry first, then move it (crash-safe).
      const winner = {
        ...newerValues(staleMeta, kept),
        ...(kept.instanceId ? { instanceId: kept.instanceId } : {}),
        // The winner keeps its place in the sidebar too.
        ...(kept.sortOrder !== undefined ? { sortOrder: kept.sortOrder } : {}),
        ...bothPriorIds(staleMeta, kept)
      }
      if (store.setWorktreeMeta && Object.keys(winner).length > 0) {
        store.setWorktreeMeta(staleTarget, winner)
      }
      const mergeOptions = { replaceDestinationMeta: true, mergeDestination: true, onRefused }
      if (store.adoptWorktreeIdentity(staleTarget, listedId, mergeOptions)) {
        adopted = true
        written.add(listedId)
        moved.set(staleId, listedId)
      }
      continue
    }
    if (kept && keptWins) {
      // The listed entry stays whole, instance id included; the old one is left, never deleted.
      const fill = absentFields(kept, staleMeta)
      if (store.setWorktreeMeta && Object.keys(fill).length > 0) {
        store.setWorktreeMeta(hostWorktreeTargetForRepo(listedId, repo), fill)
        adopted = true
        written.add(listedId)
      }
      continue
    }
    // Fill the old entry first, then move it with its sessions and lineage: a crash between the
    // two leaves both entries intact. A listed id with sessions or lineage of its own refuses.
    const fill = kept
      ? {
          ...absentFields(staleMeta, kept),
          ...bothPriorIds(staleMeta, kept),
          // An old id with no row of its own has no sidebar place; keep the listed row's.
          ...(staleRow === undefined && kept.sortOrder !== undefined
            ? { sortOrder: kept.sortOrder }
            : {})
        }
      : {}
    if (store.setWorktreeMeta && Object.keys(fill).length > 0) {
      store.setWorktreeMeta(staleTarget, fill)
    }
    // `C:\\` and `C:/` are one checkout, so at startup (`moved` given) sessions merge, not refuse.
    if (
      store.adoptWorktreeIdentity(staleTarget, listedId, {
        replaceDestinationMeta: true,
        mergeDestination: moved !== undefined,
        onRefused
      })
    ) {
      adopted = true
      written.add(listedId)
      moved?.set(staleId, listedId)
      continue
    }
    // Refused (the listed id has session residue): the newer old entry's values still win there.
    const newer = kept ? newerValues(kept, staleMeta) : {}
    if (store.setWorktreeMeta && Object.keys(newer).length > 0) {
      store.setWorktreeMeta(hostWorktreeTargetForRepo(listedId, repo), newer)
      adopted = true
      written.add(listedId)
    }
  }
  return adopted
}
