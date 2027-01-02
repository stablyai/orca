import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import {
  composeWorktreeId,
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  splitWorktreeId
} from '#shared/worktree/id'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForRepo,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { createSessionWorktreeLookup } from './session-worktree-ids-for-repo'
import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'

import {
  absentFields,
  bothPriorIds,
  keptSpellingWins,
  newerPassiveFields,
  newerValues
} from './worktree-spelling-meta-merge'

type AdoptStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
  setWorktreeMeta?: Store['setWorktreeMeta']
  getWorkspaceSession?: Store['getWorkspaceSession']
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/
// Before #57602 WSL and Windows Git spelled one drive checkout differently; each repo is checked once per process.
const checkedByStore = new WeakMap<AdoptStore, Set<string>>()

/**
 * Re-key metadata saved under `C:\…` (WSL Git listings, and the main checkout's repo.path
 * spelling) to the `C:/…` id every listing now uses, moving its sessions and lineage too. Only
 * separator direction may differ (drive, case and Unicode form stay exact). When both entries hold
 * metadata, newer user work wins (a tie keeps the listed entry; a discovery/passive-unread
 * backfill never beats user work), only fields the winner lacks fill in, and newer activity/unread
 * state plus both sides' priorWorktreeIds carry forward.
 */
export function adoptWindowsSeparatorWorktreeMeta(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  markChecked = true
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    !isGitRepoKind(repo) ||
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
  // Only the separator may differ: the runtime catalog collapses case-only Windows rows before
  // adoption runs, and stale removed rows can differ only by case or Unicode form too.
  const adopted = adoptListedSpellings(store, repo, gitWorktrees)
  if (markChecked) {
    checked.add(repo.id)
  }
  return adopted
}

/** Before any window hydrates: a session opened under the listed id first would make the listing-time
 *  move refuse and strand the old tabs (#57602). Re-keys each stored local drive id to its listed
 *  spelling: `C:/…`, `C:\…` for a repo in a distro (translateWslOutputPath), repo.path's if upgraded. */
export function rekeyStoredWindowsSeparatorWorktreeIds(
  store: AdoptStore & { getRepos: () => Repo[] }
): Map<string, string> {
  const moved = new Map<string, string>()
  const sessionIdsForRepo = createSessionWorktreeLookup(store)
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
    const sessionIds = sessionIdsForRepo(repo.id, moved.size)
    const stored = new Set([...Object.keys(readAllWorktreeMetaForRepo(store, repo)), ...sessionIds])
    const listed = [...stored].flatMap((id) => {
      const saved = splitWorktreeId(id)?.worktreePath ?? ''
      const path = saved.replace(/[\\/]/g, isWslUncPath(repo.path) ? '\\' : '/')
      return id !== keptPathId &&
        !id.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR) &&
        WINDOWS_DRIVE_PATH.test(saved) &&
        path !== saved
        ? [{ path }]
        : []
    })
    if (listed.length > 0) {
      const before = moved.size
      adoptListedSpellings(store, repo, listed, moved, sessionIds)
      // One line per repo with old ids, so a support log shows whether the re-key ran at all.
      console.info(
        `[worktrees] startup re-key for repo ${repo.id}: moved ${moved.size - before} of ${listed.length} id(s)`
      )
    }
  }
  return moved
}

function adoptListedSpellings(
  store: AdoptStore,
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  /** Startup only, before any renderer holds sessions: a live renderer's next write would drop merged tabs. */
  moved?: Map<string, string>,
  /** Ids holding tabs but no metadata row (#57602 QA); they move like any other old id. */
  sessionOnlyIds: readonly string[] = []
): boolean {
  if (!store.adoptWorktreeIdentity) {
    return false
  }
  const listedByKey = listedIdsBySeparatorKey(repo, gitWorktrees)
  if (listedByKey.size === 0) {
    return false
  }
  const keptPathId = repo.folderUpgradeGitRootPath ? composeWorktreeId(repo.id, repo.path) : null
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
  for (const [staleId, staleRow] of candidates) {
    const path = splitWorktreeId(staleId)?.worktreePath ?? ''
    const key = WINDOWS_DRIVE_PATH.test(path) ? windowsDriveSeparatorKey(staleId) : null
    const listedId = key ? listedByKey.get(key) : null
    if (!listedId || listedId === staleId || staleId === keptPathId) {
      continue
    }
    const stale = { target: hostWorktreeTargetForRepo(staleId, repo), row: staleRow, listedId }
    const kept = rowNow(listedId)
    let wroteListed: boolean
    if (!kept || !keptSpellingWins(kept, staleRow ?? {})) {
      wroteListed = moveStaleOverListed(store, repo, stale, kept, moved)
    } else if (moved) {
      wroteListed = mergeStaleIntoListed(store, stale, kept, moved)
    } else {
      wroteListed = fillListedFromStale(store, repo, stale, kept)
    }
    if (wroteListed) {
      written.add(listedId)
    }
  }
  return written.size > 0
}

/** Separator-only key -> the one listed id; null when Git lists two separator spellings of one path. */
function listedIdsBySeparatorKey(
  repo: Repo,
  gitWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Map<string, string | null> {
  const listedByKey = new Map<string, string | null>()
  for (const { path } of gitWorktrees) {
    if (!WINDOWS_DRIVE_PATH.test(path)) {
      continue
    }
    const id = composeWorktreeId(repo.id, path)
    const key = windowsDriveSeparatorKey(id)
    listedByKey.set(key, listedByKey.has(key) && listedByKey.get(key) !== id ? null : id)
  }
  return listedByKey
}

/** An entry under an old spelling (no row when only its tabs were saved) and the id Git lists now. */
type StaleSpelling = {
  target: HostWorktreeTarget
  row: WorktreeMeta | undefined
  listedId: string
}

/**
 * Startup, listed values win: the old entry's tabs and sessions must still move. Writes the
 * winner's values onto the old entry first, then moves it (crash-safe).
 */
function mergeStaleIntoListed(
  store: AdoptStore,
  stale: StaleSpelling,
  kept: WorktreeMeta,
  moved: Map<string, string>
): boolean {
  const staleMeta = stale.row ?? {}
  const values = {
    ...newerValues(staleMeta, { ...kept, ...newerPassiveFields(kept, staleMeta) }),
    ...(kept.instanceId ? { instanceId: kept.instanceId } : {}),
    // The winner keeps its place in the sidebar too.
    ...(kept.sortOrder !== undefined ? { sortOrder: kept.sortOrder } : {}),
    ...bothPriorIds(staleMeta, kept)
  }
  if (hasFieldsToSave(store, values)) {
    store.setWorktreeMeta(stale.target, values)
  }
  return moveToListedId(store, stale, moved)
}

/** Listed values win: that entry stays whole, instance id included; the old one is left, never deleted. */
function fillListedFromStale(
  store: AdoptStore,
  repo: Repo,
  stale: StaleSpelling,
  kept: WorktreeMeta
): boolean {
  const staleMeta = stale.row ?? {}
  return saveOnListedRow(store, repo, stale.listedId, {
    ...absentFields(kept, staleMeta),
    ...newerPassiveFields(kept, staleMeta),
    ...bothPriorIds(kept, staleMeta)
  })
}

/**
 * Old values win. Fills the old entry first, then moves it with its sessions and lineage: a crash
 * between the two leaves both entries intact. A listed id with sessions or lineage of its own refuses.
 */
function moveStaleOverListed(
  store: AdoptStore,
  repo: Repo,
  stale: StaleSpelling,
  kept: WorktreeMeta | undefined,
  moved: Map<string, string> | undefined
): boolean {
  const staleMeta = stale.row ?? {}
  const fill = kept
    ? {
        ...absentFields(staleMeta, kept),
        ...newerPassiveFields(staleMeta, kept),
        ...bothPriorIds(staleMeta, kept),
        // An old id with no row of its own has no identity or sidebar place; keep the listed row's.
        ...(stale.row === undefined && kept.instanceId ? { instanceId: kept.instanceId } : {}),
        ...(stale.row === undefined && kept.sortOrder !== undefined
          ? { sortOrder: kept.sortOrder }
          : {})
      }
    : {}
  if (hasFieldsToSave(store, fill)) {
    store.setWorktreeMeta(stale.target, fill)
  }
  if (moveToListedId(store, stale, moved)) {
    return true
  }
  // Refused (the listed id has session residue): the newer old entry's values still win there.
  const newer = kept
    ? {
        ...newerValues(kept, { ...staleMeta, ...newerPassiveFields(staleMeta, kept) }),
        ...bothPriorIds(kept, staleMeta)
      }
    : {}
  return saveOnListedRow(store, repo, stale.listedId, newer)
}

/** `C:\\` and `C:/` are one checkout, so at startup (`moved` given) sessions merge, not refuse. */
function moveToListedId(
  store: AdoptStore,
  { target, listedId }: StaleSpelling,
  moved: Map<string, string> | undefined
): boolean {
  const adopted = store.adoptWorktreeIdentity?.(target, listedId, {
    replaceDestinationMeta: true,
    mergeDestination: moved !== undefined,
    onRefused: moved
      ? (reason) => console.warn(`[worktrees] startup re-key left ${target.id} in place: ${reason}`)
      : undefined
  })
  if (!adopted) {
    return false
  }
  moved?.set(target.id, listedId)
  return true
}

function hasFieldsToSave(
  store: AdoptStore,
  fields: Partial<WorktreeMeta>
): store is AdoptStore & Required<Pick<AdoptStore, 'setWorktreeMeta'>> {
  return !!store.setWorktreeMeta && Object.keys(fields).length > 0
}

/** False when there is nothing to write. */
function saveOnListedRow(
  store: AdoptStore,
  repo: Repo,
  listedId: string,
  fields: Partial<WorktreeMeta>
): boolean {
  if (!hasFieldsToSave(store, fields)) {
    return false
  }
  store.setWorktreeMeta(hostWorktreeTargetForRepo(listedId, repo), fields)
  return true
}
