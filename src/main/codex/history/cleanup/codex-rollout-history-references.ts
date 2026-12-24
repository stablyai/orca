import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { codexRolloutThreadId } from './codex-rollout-names'
import { readRolloutHeader } from './codex-rollout-history-base-header'
import { createCodexRolloutForkLinks, type FreedForkParents } from './codex-rollout-fork-links'
import {
  createCodexRolloutFolderRelists,
  isStaleUnfinishedRollout,
  readNewRolloutEntries,
  recentRolloutFolders,
  type RolloutDirectoryEntry
} from './codex-rollout-folder-relists'
import {
  loadCodexRolloutHistoryBaseCache,
  type CodexRolloutHistoryBaseCache
} from './codex-rollout-history-base-cache'
import {
  findUnseenUnwalkedArchiveRoots,
  hasMissingPreScanArchivedRollout,
  resolveCodexSubdirRoots,
  snapshotArchivedRolloutRoots,
  type PreScanArchiveSnapshots,
  type ResolvedRoot
} from './codex-rollout-archive-snapshot'

export type CodexForkIndexIncompleteReason =
  | 'readError'
  | 'emptyPlainWithCompressedSibling'
  | 'archiveRestoredDuringScan'

/**
 * Fork/attached-child reference index for a single sweep.
 * Snapshots existing `archived_sessions/` filenames before walking `sessions/`, walks
 * `sessions/` to completion before resolving and walking `archived_sessions/`, ignores symlinks,
 * caches settled headers, and marks the scan incomplete whenever directory/header reads fail, an
 * empty/partial `.jsonl` sits beside a `.jsonl.zst` sibling, or archive state is unfinished or
 * restored mid-scan.
 */
export type CodexRolloutHistoryReferences = {
  /** Walks any root in `homes` not yet scanned in this sweep. False if scan is incomplete. */
  scan(homes: readonly string[]): Promise<boolean>
  /** Backfill only. Rechecks folders where Codex may have published a fork since the scan. */
  refresh?(homes: readonly string[], verifyOnly?: boolean): Promise<boolean>
  /** Why `scan` returned false, so cleanup can record and log the exact keep reason. */
  getIncompleteReasons?(): Promise<readonly CodexForkIndexIncompleteReason[]>
  isReferenced(rolloutId: string): Promise<boolean>
  hasAttachedChild(threadId: string): Promise<boolean>
  forget(rolloutId: string, threadId?: string | null): Promise<FreedForkParents>
  save(): Promise<void>
}

export function createCodexRolloutHistoryReferences(
  cachePath: string,
  signal?: AbortSignal,
  hooks?: { onDirectoryListed?: (dir: string) => void }
): CodexRolloutHistoryReferences & Required<Pick<CodexRolloutHistoryReferences, 'refresh'>> {
  let cache: CodexRolloutHistoryBaseCache | undefined
  let pruned = false
  let warned = false
  let archiveSnapshotIncomplete = false
  const seen = new Set<string>()
  const incompleteReasons = new Set<CodexForkIndexIncompleteReason>()
  // Maps each real root path to whether its single DFS completed cleanly.
  const scannedRoots = new Map<string, boolean>()
  // Caches existing/failed root resolutions; absent roots are never cached so newly created
  // `archived_sessions/` dirs are still discovered after walking `sessions/`.
  const resolvedRoots = new Map<string, ResolvedRoot>()
  const topLevelNonFilesByRoot = new Map<string, ReadonlySet<string>>()
  const forks = createCodexRolloutForkLinks()
  const relists = createCodexRolloutFolderRelists(signal)
  const onReadError = () => incompleteReasons.add('readError')

  const walkRoot = async (
    rootPath: string,
    isArchivedRoot: boolean,
    watchedFolders?: ReadonlySet<string>,
    refreshedEntries?: RolloutDirectoryEntry[]
  ) => {
    let complete = true
    let topLevelReadFailed = false
    const nonFileTopLevelNames = new Set<string>()
    const incompleteRolloutIds = new Set<string>()
    const stack: string[] = [rootPath]
    while (stack.length > 0) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
      let remember: ((names: number) => void) | undefined
      let entries: RolloutDirectoryEntry[]
      try {
        remember = watchedFolders?.has(dir)
          ? await relists.beforeWalk(dir, isArchivedRoot)
          : undefined
        entries = refreshedEntries ?? (await readdir(dir, { withFileTypes: true }))
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          complete = false
          if (dir === rootPath) {
            topLevelReadFailed = true
          }
          incompleteReasons.add('readError')
        }
        continue
      }
      hooks?.onDirectoryListed?.(dir)
      let unfinished = false
      const files = new Set<string>()
      for (const entry of entries) {
        if (entry.isFile()) {
          files.add(entry.name)
        } else if (dir === rootPath) {
          nonFileTopLevelNames.add(entry.name)
        }
      }
      for (const entry of entries) {
        signal?.throwIfAborted()
        const fullPath = join(dir, entry.name)
        if (entry.isDirectory()) {
          stack.push(fullPath)
          continue
        }
        // Skip symlinks and non-regular files so links (including into WSL) are never traversed.
        if (!entry.isFile()) {
          continue
        }
        // Prefer plain `.jsonl` over a `.jsonl.zst` sibling in the same folder.
        if (entry.name.endsWith('.jsonl.zst') && files.has(entry.name.slice(0, -4))) {
          continue
        }
        const rolloutId = codexPhysicalRolloutId(entry.name)
        if (!rolloutId || seen.has(rolloutId)) {
          continue
        }
        const threadId = codexRolloutThreadId(entry.name)
        const cached = cache!.get(rolloutId)
        if (cached !== undefined) {
          seen.add(rolloutId)
          forks.link(rolloutId, cached.base, cached.attachedTo, threadId)
          continue
        }
        const header = await readRolloutHeader(fullPath, signal)
        if (header.kind === 'error') {
          complete = false
          incompleteReasons.add('readError')
          incompleteRolloutIds.add(rolloutId)
          continue
        }
        if (header.kind === 'unfinished') {
          // Never re-read the compressed copy: keep rollouts when an unfinished plain file sits
          // beside a `.jsonl.zst` sibling that may hold settled fork links.
          if (entry.name.endsWith('.jsonl') && files.has(`${entry.name}.zst`)) {
            complete = false
            incompleteReasons.add('emptyPlainWithCompressedSibling')
            incompleteRolloutIds.add(rolloutId)
          } else if (isArchivedRoot) {
            // Archived entries that vanish or are unfinished after readdir may have been restored.
            complete = false
            archiveSnapshotIncomplete ||= !refreshedEntries
            incompleteReasons.add('archiveRestoredDuringScan')
            incompleteRolloutIds.add(rolloutId)
          } else if (
            !unfinished &&
            (refreshedEntries || remember) &&
            !(await isStaleUnfinishedRollout(fullPath))
          ) {
            unfinished = true
          }
          continue
        }
        seen.add(rolloutId)
        forks.link(rolloutId, header.base, header.attachedTo, threadId)
        await cache!.set(rolloutId, header.base, header.attachedTo)
      }
      // A header can finish without changing its directory stamp.
      if (!unfinished) {
        remember?.(entries.length)
      } else if (refreshedEntries) {
        complete = false
      }
    }
    return {
      complete,
      topLevelReadFailed,
      nonFileTopLevelNames,
      incompleteRolloutIds
    }
  }

  const scanSubdirPhase = async (
    homes: readonly string[],
    subdir: 'sessions' | 'archived_sessions',
    seenRootsInCall: Set<string>,
    archiveSnapshot?: PreScanArchiveSnapshots
  ): Promise<boolean> => {
    const resolved = await resolveCodexSubdirRoots({
      homes,
      subdir,
      resolvedRoots,
      onReadError,
      signal
    })
    let complete = resolved.complete
    const isArchived = subdir === 'archived_sessions'
    const reconciledArchivedRoots = new Set<string>()
    for (const rootPath of resolved.paths) {
      if (seenRootsInCall.has(rootPath)) {
        continue
      }
      seenRootsInCall.add(rootPath)
      const prior = scannedRoots.get(rootPath)
      if (prior !== undefined) {
        complete &&= prior
        continue
      }
      const watched = isArchived ? new Set([rootPath]) : recentRolloutFolders(rootPath)
      const outcome = await walkRoot(rootPath, isArchived, watched)
      if (outcome.nonFileTopLevelNames.size > 0) {
        topLevelNonFilesByRoot.set(rootPath, outcome.nonFileTopLevelNames)
      }
      let ok = outcome.complete
      if (isArchived) {
        reconciledArchivedRoots.add(rootPath)
        if (!outcome.complete || outcome.topLevelReadFailed) {
          archiveSnapshotIncomplete = true
        }
        if (
          !outcome.topLevelReadFailed &&
          hasMissingPreScanArchivedRollout({
            before: archiveSnapshot?.snapshotsByPath.get(rootPath),
            nonFileTopLevelNames: outcome.nonFileTopLevelNames,
            incompleteRolloutIds: outcome.incompleteRolloutIds,
            seen
          })
        ) {
          ok = false
          archiveSnapshotIncomplete = true
          incompleteReasons.add('archiveRestoredDuringScan')
        }
      }
      scannedRoots.set(rootPath, ok)
      if (!ok) {
        complete = false
      }
    }
    if (isArchived && archiveSnapshot) {
      const unseenUnwalked = findUnseenUnwalkedArchiveRoots({
        archiveSnapshot,
        reconciledArchivedRoots,
        topLevelNonFilesByRoot,
        seen
      })
      for (const prePath of unseenUnwalked) {
        archiveSnapshotIncomplete = true
        scannedRoots.set(prePath, false)
        incompleteReasons.add('archiveRestoredDuringScan')
        complete = false
      }
    }
    return complete
  }

  return {
    scan: async (homes) => {
      try {
        signal?.throwIfAborted()
        cache ??= await loadCodexRolloutHistoryBaseCache(cachePath)
        const seenRootsInCall = new Set<string>()
        const archiveSnapshot = await snapshotArchivedRolloutRoots({
          homes,
          resolvedRoots,
          scannedRoots,
          onIncomplete: (reason) => incompleteReasons.add(reason),
          signal
        })
        if (!archiveSnapshot.complete) {
          archiveSnapshotIncomplete = true
        }
        // Resolve and walk `sessions/` to completion BEFORE resolving `archived_sessions/`, so a
        // fork moved into a newly created `archived_sessions/` dir mid-scan is still discovered.
        const sessionsComplete = await scanSubdirPhase(homes, 'sessions', seenRootsInCall)
        const archivedComplete = await scanSubdirPhase(
          homes,
          'archived_sessions',
          seenRootsInCall,
          archiveSnapshot
        )
        const complete =
          !archiveSnapshotIncomplete &&
          archiveSnapshot.complete &&
          sessionsComplete &&
          archivedComplete
        if (complete && !pruned && seenRootsInCall.size > 0) {
          pruned = true
          cache.prune(seen)
        }
        if (!complete && !warned) {
          warned = true
          const reasons = [...incompleteReasons].join(', ') || 'readError'
          console.warn(
            `[workspace-cleanup] Codex fork index incomplete (${reasons}); keeping rollouts`
          )
        }
        return complete
      } catch (error) {
        await cache?.save()
        throw error
      }
    },
    refresh: (homes, verifyOnly = false) =>
      relists.refresh(homes, scannedRoots, verifyOnly, async (path, archive, names) => {
        const entries = await readNewRolloutEntries(path, names, seen, signal)
        return entries !== null && (await walkRoot(path, archive, undefined, entries)).complete
      }),
    getIncompleteReasons: async () => [...incompleteReasons],
    isReferenced: async (rolloutId) => forks.isReferenced(rolloutId),
    hasAttachedChild: async (threadId) => forks.hasAttachedChild(threadId),
    forget: async (rolloutId, threadId) => {
      cache?.delete(rolloutId)
      seen.delete(rolloutId)
      return forks.forget(rolloutId, threadId)
    },
    save: async () => {
      await cache?.save()
    }
  }
}
