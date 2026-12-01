import { readdir, realpath } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readHistoryBaseOrTwin } from './codex-rollout-history-base-header'
import { isNamedOn, recentDates } from './codex-rollout-recent-dates'
import { linksIntoWsl, lstatUnlessAbsent, statUnlessAbsent } from './codex-rollout-path-probes'
import type { OwnFolderMutation } from './codex-rollout-folder-stamps'
import {
  createCodexRolloutFolderRelists,
  resolveCodexRolloutRoots
} from './codex-rollout-folder-relists'

export type { OwnFolderMutation }
import {
  createCodexRolloutForkLinks,
  hasReturnedDeletedFork,
  type DeletedForkRecord
} from './codex-rollout-fork-links'
import {
  loadCodexRolloutHistoryBaseCache,
  type CodexRolloutHistoryBaseCache
} from './codex-rollout-history-base-cache'

// Codex creates a rollout empty and writes its header after collecting git info.
const UNFINISHED_HEADER_GRACE_MS = 10 * 60 * 1000
const PENDING_RETRY_MS = 5000

/**
 * Which rollouts other rollouts read their history prefix from (`session_meta.history_base`); a
 * forked chat stores only its own turns and reads the rest from its parent's file. One per sweep.
 */
export type CodexRolloutHistoryReferences = {
  /** Reads every folder of these homes not read yet. False: a folder couldn't be read. */
  prepare(homes: readonly string[]): Promise<boolean>
  /**
   * `prepare`, then re-lists the folders a new or newly archived rollout lands in, when they
   * changed. False when a folder couldn't be read or the re-list cap was reached.
   */
  refresh(homes: readonly string[]): Promise<boolean>
  /** Whether `refresh` would be refused now, without spending anything: cheap, to ask first. */
  refreshBlocked(homes: readonly string[]): Promise<boolean>
  /** Also reads again any deleted fork of it that came back under a name it was deleted from. */
  isReferenced(rolloutId: string): Promise<boolean>
  /**
   * Drops a deleted rollout; returns the parent it was the last fork of. `paths`: every name it
   * could come back under (each home, plain or packed).
   */
  forget(rolloutId: string, paths: readonly string[]): Promise<string | null>
  /** Updates folder stamps and known names for files unlinked by this sweep. */
  noteUnlinked(mutations: readonly OwnFolderMutation[]): Promise<void> | void
  save(): Promise<void>
}

/** A folder, rollout or link to read again: it couldn't be settled yet. */
type Pending = { kind: 'folder' | 'rollout' | 'link'; rolloutId: string | null; recursive: boolean }

/** The index itself; the sweep runs it in a worker (codex-rollout-history-references-client). */
export function createCodexRolloutHistoryReferences(
  cachePath: string,
  signal?: AbortSignal
): CodexRolloutHistoryReferences {
  let cache: CodexRolloutHistoryBaseCache | undefined
  let warned = false
  let pruned = false
  const seen = new Set<string>()
  // Old rollouts with no header to read: re-listing a folder doesn't read them again.
  const headerless = new Set<string>()
  const forks = createCodexRolloutForkLinks()
  // Each parent's deleted forks by name: a backup can put one back anywhere, even in an old folder.
  const deletedForks = new Map<string, DeletedForkRecord[]>()
  // Real sessions/archived_sessions folders read in full.
  const walkedRoots = new Set<string>()
  // Each re-listed folder's names when last listed.
  const listedNames = new Map<string, Set<string>>()
  // Unreadable folders keep the index incomplete; unsettled individual rollouts are skipped per file.
  const pendingFolders = new Map<string, Pending>()
  const pendingRollouts = new Map<string, Pending>()
  let pendingRetriedAt = 0
  const relists = createCodexRolloutFolderRelists(signal)
  // Recently named rollout links with no target: a target can appear without a folder changing.
  const dangling = new Map<string, string>()

  const link = (rolloutId: string, base: string | null): void => {
    seen.add(rolloutId)
    forks.link(rolloutId, base)
  }

  /** False when this rollout's header can't be settled yet; vanished rollouts settle as gone. */
  const visitRollout = async (path: string, rolloutId: string): Promise<boolean> => {
    if (seen.has(rolloutId)) {
      return true
    }
    const cached = cache!.get(rolloutId)
    if (cached !== undefined) {
      link(rolloutId, cached)
      return true
    }
    const header = await readHistoryBaseOrTwin(path)
    if (header === 'vanished' || header === 'failed') {
      return header === 'vanished'
    }
    if (header === 'unreadable' || !header.settled) {
      const entry = await statUnlessAbsent(path)
      if (!entry) {
        return entry === null
      }
      // Unfinished headers stay uncached for later retries; old unreadable ones stop retrying.
      const old = Date.now() - entry.mtimeMs >= UNFINISHED_HEADER_GRACE_MS
      if (old) {
        headerless.add(rolloutId)
      }
      return old
    }
    link(rolloutId, header.base)
    await cache!.set(rolloutId, header.base)
    return true
  }

  type VisitOutcome = 'settled' | 'pending-rollout' | 'pending-folder'

  const visitLink = async (
    path: string,
    entry: Pending,
    visited: Set<string>
  ): Promise<VisitOutcome> => {
    // Never follow a link into WSL: touching it can start a distro.
    if (await linksIntoWsl(path)) {
      return 'settled'
    }
    const target = await statUnlessAbsent(path)
    if (target === undefined) {
      return entry.rolloutId ? 'pending-rollout' : 'pending-folder'
    }
    dangling.delete(path)
    if (target === null) {
      if (entry.rolloutId) {
        dangling.set(path, entry.rolloutId)
      }
      return 'settled'
    }
    if (target.isFile()) {
      return !entry.rolloutId || (await visitRollout(path, entry.rolloutId))
        ? 'settled'
        : 'pending-rollout'
    }
    if (!target.isDirectory() || !entry.recursive) {
      return 'settled'
    }
    const real = await realpath(path).catch(() => null)
    if (real === null || visited.has(real)) {
      return real === null ? 'pending-folder' : 'settled'
    }
    visited.add(real)
    return (await walk(path, visited, true)) ? 'settled' : 'pending-folder'
  }

  const visit = async (path: string, entry: Pending, visited: Set<string>): Promise<void> => {
    let outcome: VisitOutcome
    if (entry.kind === 'rollout') {
      outcome = (await visitRollout(path, entry.rolloutId!)) ? 'settled' : 'pending-rollout'
    } else if (entry.kind === 'folder') {
      outcome = (await walk(path, visited, entry.recursive)) ? 'settled' : 'pending-folder'
    } else {
      outcome = await visitLink(path, entry, visited)
    }
    pendingFolders.delete(path)
    pendingRollouts.delete(path)
    if (outcome !== 'settled') {
      ;(outcome === 'pending-folder' ? pendingFolders : pendingRollouts).set(path, entry)
    }
  }

  /** False when the folder itself couldn't be listed; entries that couldn't be read go pending. */
  const walk = async (
    folder: string,
    visited: Set<string>,
    recursive: boolean
  ): Promise<boolean> => {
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
      if (entry.isFile()) {
        if (rolloutId) {
          await visit(path, { kind: 'rollout', rolloutId, recursive }, visited)
        }
      } else if (entry.isDirectory()) {
        if (recursive) {
          await visit(path, { kind: 'folder', rolloutId, recursive }, visited)
        }
      } else if (entry.isSymbolicLink()) {
        await visit(path, { kind: 'link', rolloutId, recursive }, visited)
      }
    }
    return true
  }

  /** Reads the names a flat folder gained since its last listing: names only, no stat per known one. */
  const relistNames = async (folder: string, visited: Set<string>): Promise<boolean> => {
    let names: string[]
    try {
      names = await readdir(folder)
    } catch (error) {
      return isDefinitiveAbsence(error)
    }
    const known = listedNames.get(folder)
    for (const name of names) {
      const rolloutId = codexPhysicalRolloutId(name)
      // A rollout name is skipped once read: a forgotten one restored under its name is read again.
      if (rolloutId ? seen.has(rolloutId) || headerless.has(rolloutId) : known?.has(name)) {
        continue
      }
      signal?.throwIfAborted()
      const path = join(folder, name)
      const entry = await lstatUnlessAbsent(path)
      if (entry === null) {
        continue
      }
      if (entry === undefined) {
        const target = rolloutId ? pendingRollouts : pendingFolders
        target.set(path, { kind: 'link', rolloutId, recursive: false })
      } else if (entry.isFile() && rolloutId) {
        await visit(path, { kind: 'rollout', rolloutId, recursive: false }, visited)
      } else if (entry.isSymbolicLink()) {
        await visit(path, { kind: 'link', rolloutId, recursive: false }, visited)
      }
    }
    listedNames.set(folder, new Set(names))
    return true
  }

  const update = async (homes: readonly string[], recent: boolean): Promise<boolean> => {
    try {
      signal?.throwIfAborted()
      cache ??= await loadCodexRolloutHistoryBaseCache(cachePath)
      const visited = new Set<string>()
      const dates = recentDates()
      const resolved = await resolveCodexRolloutRoots(homes, visited)
      const { roots } = resolved
      let complete = resolved.complete
      // New rollouts land in today's dated folders; archiving moves them to the flat folder.
      const walked = roots.filter((root) => walkedRoots.has(root.path))
      const folders = recent ? await relists.settle(walked, dates) : []
      for (const [path, entry] of Array.from(pendingFolders)) {
        signal?.throwIfAborted()
        await visit(path, entry, visited)
      }
      // A header still being written settles in seconds: retrying it for every candidate
      // in a burst would only repeat the same reads.
      if (pendingRollouts.size > 0 && Date.now() - pendingRetriedAt >= PENDING_RETRY_MS) {
        pendingRetriedAt = Date.now()
        for (const [path, entry] of Array.from(pendingRollouts)) {
          signal?.throwIfAborted()
          await visit(path, entry, visited)
        }
      }
      if (recent) {
        for (const [path, rolloutId] of Array.from(dangling)) {
          if (isNamedOn(path, dates)) {
            await visit(path, { kind: 'link', rolloutId, recursive: false }, visited)
          } else {
            dangling.delete(path)
          }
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
        complete = (await relists.relist(folder, (path) => relistNames(path, visited))) && complete
      }
      complete &&= !recent || (await relists.unchanged(roots, dates))
      complete &&= pendingFolders.size === 0
      // Once every folder was read in full with no pending rollouts, stale cache entries drop out.
      if (complete && pendingRollouts.size === 0 && !pruned) {
        pruned = true
        cache.prune(seen)
      }
      if (!complete && !warned) {
        warned = true
        console.warn(
          '[workspace-cleanup] Some Codex rollout folders could not be read; keeping forks'
        )
      }
      return complete
    } catch (error) {
      await cache?.save()
      throw error
    }
  }

  return {
    prepare: (homes) => update(homes, false),
    refresh: (homes) => update(homes, true),
    refreshBlocked: async (homes) =>
      relists.blocked((await resolveCodexRolloutRoots(homes, new Set())).roots, recentDates()),
    isReferenced: async (rolloutId) =>
      (await hasReturnedDeletedFork(deletedForks.get(rolloutId) ?? [], link)) ||
      forks.isReferenced(rolloutId),
    forget: async (rolloutId, paths) => {
      cache?.delete(rolloutId)
      seen.delete(rolloutId)
      headerless.delete(rolloutId)
      const base = forks.baseOf(rolloutId)
      if (base) {
        const deleted = deletedForks.get(base) ?? []
        deleted.push(...paths.map((path) => ({ rolloutId, path })))
        deletedForks.set(base, deleted)
      }
      return forks.forget(rolloutId)
    },
    noteUnlinked: (mutations) => {
      for (const { folder, fileName, before, after } of mutations) {
        listedNames.get(folder)?.delete(fileName)
        relists.noteOwnMutation(folder, before, after)
      }
    },
    save: async () => {
      relists.report()
      await cache?.save()
    }
  }
}
