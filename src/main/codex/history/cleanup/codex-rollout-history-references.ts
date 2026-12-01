import { readdir, realpath } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import {
  checkPendingRolloutStat,
  readRolloutHeaderStatus,
  type PendingRolloutStat
} from './codex-rollout-history-base-header'
import { isNamedOn, recentDates } from './codex-rollout-recent-dates'
import { linksIntoWsl, lstatUnlessAbsent, statUnlessAbsent } from './codex-rollout-path-probes'
import type { OwnFolderUnlink } from './codex-rollout-folder-stamps'
import {
  createCodexRolloutFolderRelists,
  resolveCodexRolloutRoots,
  type CodexRolloutRoot
} from './codex-rollout-folder-relists'
import { createCodexRolloutForkLinks, hasReturnedDeletedFork } from './codex-rollout-fork-links'
import { loadCodexRolloutHistoryBaseCache } from './codex-rollout-history-base-cache'
import type {
  CodexRolloutHistoryReferences,
  RefreshOutcome
} from './codex-rollout-history-references-protocol'

export type { CodexRolloutHistoryReferences, OwnFolderUnlink, RefreshOutcome }

const PENDING_RETRY_MS = 5000
const STAT_CHECK_CAP = 16

/** A folder, rollout or link to read again: it couldn't be settled yet. */
type Pending = {
  kind: 'folder' | 'rollout' | 'link'
  rolloutId: string | null
  recursive: boolean
  stat?: PendingRolloutStat
}
type VisitOutcome = 'settled' | 'unfinished' | 'blocking'

/** The index itself; the sweep runs it in a worker (codex-rollout-history-references-client). */
export function createCodexRolloutHistoryReferences(
  cachePath: string,
  signal?: AbortSignal
): CodexRolloutHistoryReferences {
  let cache: Awaited<ReturnType<typeof loadCodexRolloutHistoryBaseCache>> | undefined
  let warned = false
  let pruned = false
  const seen = new Set<string>()
  // Old rollouts with no header to read: re-listing a folder doesn't read them again.
  const headerless = new Set<string>()
  const forks = createCodexRolloutForkLinks()
  // Each parent's deleted forks by name: a backup can put one back anywhere, even in an old folder.
  const deletedForks = new Map<string, { rolloutId: string; path: string }[]>()
  // Real sessions/archived_sessions folders read in full.
  const walkedRoots = new Set<string>()
  // Each re-listed folder's names when last listed.
  const listedNames = new Map<string, Set<string>>()
  // Unreadable folders or transient OS read errors block the index; fresh unfinished headers do not.
  const blockingPending = new Map<string, Pending>()
  const pendingRollouts = new Map<string, Pending>()
  let pendingRetriedAt = 0
  let currentRoots: readonly CodexRolloutRoot[] = []
  const relists = createCodexRolloutFolderRelists(signal)
  // Recently named rollout links with no target: a target can appear without a folder changing.
  const dangling = new Map<string, string>()

  const link = (rolloutId: string, base: string | null): void => {
    seen.add(rolloutId)
    forks.link(rolloutId, base)
  }

  /** Settled on read/vanish/old-unreadable, blocking under 5 s or OS error, unfinished otherwise. */
  const visitRollout = async (path: string, rolloutId: string, pending: Pending) => {
    if (seen.has(rolloutId)) {
      return 'settled'
    }
    const cached = cache!.get(rolloutId)
    if (cached !== undefined) {
      link(rolloutId, cached)
      return 'settled'
    }
    const status = await readRolloutHeaderStatus(path, currentRoots)
    if (status.kind === 'settled') {
      link(rolloutId, status.base)
      await cache!.set(rolloutId, status.base)
      return 'settled'
    }
    if (status.kind === 'headerless') {
      headerless.add(rolloutId)
      return 'settled'
    }
    if (status.kind === 'unfinished') {
      pending.stat = { path: status.statPath, size: status.size, mtimeMs: status.mtimeMs }
      return 'unfinished'
    }
    return status.kind === 'vanished' ? 'settled' : 'blocking'
  }

  const visitLink = async (path: string, entry: Pending, visited: Set<string>) => {
    // Never follow a link into WSL: touching it can start a distro.
    if (await linksIntoWsl(path)) {
      return 'settled'
    }
    const target = await statUnlessAbsent(path)
    if (target === undefined) {
      return 'blocking'
    }
    dangling.delete(path)
    if (target === null) {
      if (entry.rolloutId) {
        const entryLink = await lstatUnlessAbsent(path)
        if (!entryLink) {
          return entryLink === null ? visitRollout(path, entry.rolloutId, entry) : 'blocking'
        }
        dangling.set(path, entry.rolloutId)
      }
      return 'settled'
    }
    if (target.isFile()) {
      return entry.rolloutId ? visitRollout(path, entry.rolloutId, entry) : 'settled'
    }
    if (!target.isDirectory() || !entry.recursive) {
      return 'settled'
    }
    const real = await realpath(path).catch(() => null)
    if (real === null || visited.has(real)) {
      return real === null ? 'blocking' : 'settled'
    }
    visited.add(real)
    return (await walk(path, visited, true)) ? 'settled' : 'blocking'
  }

  const visit = async (path: string, entry: Pending, visited: Set<string>): Promise<void> => {
    const outcome: VisitOutcome =
      entry.kind === 'rollout'
        ? await visitRollout(path, entry.rolloutId!, entry)
        : entry.kind === 'folder'
          ? (await walk(path, visited, entry.recursive))
            ? 'settled'
            : 'blocking'
          : await visitLink(path, entry, visited)
    blockingPending.delete(path)
    pendingRollouts.delete(path)
    if (outcome !== 'settled') {
      ;(outcome === 'blocking' ? blockingPending : pendingRollouts).set(path, entry)
    }
  }

  /** False when the folder itself couldn't be listed; entries that couldn't be read go pending. */
  const walk = async (folder: string, visited: Set<string>, recursive: boolean) => {
    let entries: Dirent[]
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch (error) {
      return isDefinitiveAbsence(error)
    }
    for (const entry of entries) {
      signal?.throwIfAborted()
      const path = join(folder, entry.name)
      const rolloutId = codexPhysicalRolloutId(entry.name)
      if (rolloutId && seen.has(rolloutId)) {
        continue
      }
      if (entry.isFile() && rolloutId) {
        await visit(path, { kind: 'rollout', rolloutId, recursive }, visited)
      } else if (entry.isDirectory() && recursive) {
        await visit(path, { kind: 'folder', rolloutId, recursive }, visited)
      } else if (entry.isSymbolicLink()) {
        await visit(path, { kind: 'link', rolloutId, recursive }, visited)
      }
    }
    if (relists.isTracked(folder)) {
      listedNames.set(folder, new Set(entries.map((entry) => entry.name)))
    }
    return true
  }

  /** Reads the names a flat folder gained since its last listing: names only, no stat per known one. */
  const relistNames = async (folder: string, visited: Set<string>) => {
    let names: string[]
    try {
      names = await readdir(folder)
    } catch (error) {
      return { ok: isDefinitiveAbsence(error), sawNewEntry: false }
    }
    const known = listedNames.get(folder)
    let sawNewEntry = false
    for (const name of names) {
      const rolloutId = codexPhysicalRolloutId(name)
      // A rollout name is skipped once read: a forgotten one restored under its name is read again.
      if (rolloutId ? seen.has(rolloutId) || headerless.has(rolloutId) : known?.has(name)) {
        continue
      }
      signal?.throwIfAborted()
      const path = join(folder, name)
      // Known pending entries stay behind the shared retry/stat gate instead of re-reading here.
      if (pendingRollouts.has(path) || blockingPending.has(path)) {
        continue
      }
      if (!known?.has(name)) {
        sawNewEntry = true
      }
      const entry = await lstatUnlessAbsent(path)
      if (entry === undefined) {
        blockingPending.set(path, { kind: 'link', rolloutId, recursive: false })
      } else if (rolloutId && (entry === null || entry.isFile())) {
        await visit(path, { kind: 'rollout', rolloutId, recursive: false }, visited)
      } else if (entry?.isSymbolicLink()) {
        await visit(path, { kind: 'link', rolloutId, recursive: false }, visited)
      }
    }
    listedNames.set(folder, new Set(names))
    return { ok: true, sawNewEntry }
  }

  const update = async (homes: readonly string[], recent: boolean): Promise<RefreshOutcome> => {
    try {
      signal?.throwIfAborted()
      cache ??= await loadCodexRolloutHistoryBaseCache(cachePath)
      const visited = new Set<string>()
      const dates = recentDates()
      const { roots, complete: rootsOk } = await resolveCodexRolloutRoots(homes, visited)
      currentRoots = roots
      let complete = rootsOk
      let capped = false
      // New rollouts land in today's dated folders; archiving moves them to the flat folder.
      const walked = roots.filter((root) => walkedRoots.has(root.path))
      const folders = recent ? await relists.settle(walked, dates) : []
      // Pace retries of blocking errors and unfinished headers to avoid O(candidates * errors).
      const hasPending = () => blockingPending.size > 0 || pendingRollouts.size > 0
      if (hasPending() && Date.now() - pendingRetriedAt >= PENDING_RETRY_MS) {
        pendingRetriedAt = Date.now()
        for (const [path, entry] of [...pendingRollouts, ...blockingPending]) {
          signal?.throwIfAborted()
          await visit(path, entry, visited)
        }
      } else if (recent && pendingRollouts.size > 0 && pendingRollouts.size <= STAT_CHECK_CAP) {
        for (const [path, entry] of Array.from(pendingRollouts)) {
          signal?.throwIfAborted()
          const state = await checkPendingRolloutStat(path, entry.stat)
          if (state === 'wsl') {
            pendingRollouts.delete(path)
          } else if (state === 'changed') {
            await visit(path, entry, visited)
          }
        }
      }
      for (const [path, rolloutId] of recent ? Array.from(dangling) : []) {
        if (isNamedOn(path, dates)) {
          await visit(path, { kind: 'link', rolloutId, recursive: false }, visited)
        } else {
          dangling.delete(path)
        }
      }
      for (const root of roots.filter((entry) => !walkedRoots.has(entry.path))) {
        const stamp = await relists.beforeWalk(root, dates)
        const read = await walk(root.path, visited, true)
        complete &&= read
        if (read) {
          walkedRoots.add(root.path)
          stamp()
        }
      }
      for (const folder of folders) {
        const outcome = await relists.relist(folder, (path) => relistNames(path, visited))
        capped ||= outcome === 'relistCap'
        complete &&= outcome === 'ok'
      }
      pendingRetriedAt = hasPending() ? pendingRetriedAt || Date.now() : 0
      complete &&= !recent || (await relists.unchanged(roots, dates))
      // Past STAT_CHECK_CAP we cannot verify pending headers per refresh, so defer conservatively.
      complete &&= blockingPending.size === 0 && pendingRollouts.size <= STAT_CHECK_CAP
      // Once every folder was read in full with no pending rollouts, stale cache entries drop out.
      if (complete && pendingRollouts.size === 0 && !pruned) {
        pruned = true
        cache.prune(seen)
      }
      if (!complete && !capped && !warned) {
        warned = true
        console.warn(
          '[workspace-cleanup] Some Codex rollout folders could not be read; keeping forks'
        )
      }
      return complete ? 'ok' : capped ? 'relistCap' : 'incomplete'
    } catch (error) {
      await cache?.save()
      throw error
    }
  }

  return {
    prepare: async (homes) => (await update(homes, false)) === 'ok',
    refresh: (homes) => update(homes, true),
    refreshBlocked: async (homes, targetFolders) => {
      const { roots } = await resolveCodexRolloutRoots(homes, new Set())
      return relists.blocked(roots, recentDates(), targetFolders)
    },
    isReferenced: async (rolloutId) =>
      (await hasReturnedDeletedFork(deletedForks.get(rolloutId) ?? [], link)) ||
      forks.isReferenced(rolloutId),
    forget: async (rolloutId, paths) => {
      cache?.delete(rolloutId)
      seen.delete(rolloutId)
      headerless.delete(rolloutId)
      const base = forks.baseOf(rolloutId)
      if (base) {
        deletedForks.set(base, [
          ...(deletedForks.get(base) ?? []),
          ...paths.map((path) => ({ rolloutId, path }))
        ])
      }
      return forks.forget(rolloutId)
    },
    noteUnlinked: (unlinks) => {
      for (const { folder, fileName } of unlinks) {
        listedNames.get(folder)?.delete(fileName)
      }
      relists.noteOwnUnlink(Array.from(new Set(unlinks.map((entry) => entry.folder))))
    },
    save: async () => {
      relists.report()
      await cache?.save()
    }
  }
}
