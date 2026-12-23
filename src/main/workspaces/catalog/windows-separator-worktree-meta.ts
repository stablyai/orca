import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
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

import {
  absentFields,
  bothPriorIds,
  isBackfillOnly,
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
        WINDOWS_DRIVE_PATH.test(path) &&
        path.includes('\\')
        ? [{ path: path.replace(/\\/g, '/') }]
        : []
    })
    if (listed.length > 0) {
      const before = moved.size
      adoptListedSpellings(store, repo, listed, moved, sessionIds)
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
  /** Startup only, before any renderer holds sessions: a live renderer's next write would drop merged tabs. */
  moved?: Map<string, string>,
  /** Ids holding tabs but no metadata row (#57602 QA); they move like any other old id. */
  sessionOnlyIds: readonly string[] = []
): boolean {
  if (!store.adoptWorktreeIdentity) {
    return false
  }
  // Separator-only key -> the one listed id; null when Git lists two separator spellings of one path.
  const listedByKey = new Map<string, string | null>()
  for (const { path } of gitWorktrees) {
    if (!WINDOWS_DRIVE_PATH.test(path)) {
      continue
    }
    const id = composeWorktreeId(repo.id, path)
    const key = windowsDriveSeparatorKey(id)
    listedByKey.set(key, listedByKey.has(key) && listedByKey.get(key) !== id ? null : id)
  }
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
  let adopted = false
  for (const [staleId, staleRow] of candidates) {
    const staleMeta: Partial<WorktreeMeta> = staleRow ?? {}
    const path = splitWorktreeId(staleId)?.worktreePath ?? ''
    const key = WINDOWS_DRIVE_PATH.test(path) ? windowsDriveSeparatorKey(staleId) : null
    const listedId = key ? listedByKey.get(key) : null
    if (!listedId || listedId === staleId || staleId === keptPathId) {
      continue
    }
    const staleTarget = hostWorktreeTargetForRepo(staleId, repo)
    const kept = rowNow(listedId)
    // Newer work wins; a tie keeps the listed entry; a discovery/passive backfill never beats user
    // work, and a backfill-only listed row yields so the old row moves with its tabs and instanceId.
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
        ...newerValues(staleMeta, { ...kept, ...newerPassiveFields(kept, staleMeta) }),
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
      const fill = {
        ...absentFields(kept, staleMeta),
        ...newerPassiveFields(kept, staleMeta),
        ...bothPriorIds(kept, staleMeta)
      }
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
          ...newerPassiveFields(staleMeta, kept),
          ...bothPriorIds(staleMeta, kept),
          // An old id with no row of its own has no identity or sidebar place; keep the listed row's.
          ...(staleRow === undefined && kept.instanceId ? { instanceId: kept.instanceId } : {}),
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
    const newer = kept
      ? {
          ...newerValues(kept, { ...staleMeta, ...newerPassiveFields(staleMeta, kept) }),
          ...bothPriorIds(kept, staleMeta)
        }
      : {}
    if (store.setWorktreeMeta && Object.keys(newer).length > 0) {
      store.setWorktreeMeta(hostWorktreeTargetForRepo(listedId, repo), newer)
      adopted = true
      written.add(listedId)
    }
  }
  return adopted
}
