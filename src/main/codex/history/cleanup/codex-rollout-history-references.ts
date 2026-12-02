import { readdir } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { codexRolloutThreadId } from './codex-rollout-names'
import { readRolloutHeader } from './codex-rollout-history-base-header'
import { createCodexRolloutForkLinks, type FreedForkParents } from './codex-rollout-fork-links'
import {
  loadCodexRolloutHistoryBaseCache,
  type CodexRolloutHistoryBaseCache
} from './codex-rollout-history-base-cache'
import {
  findUnseenSwitchedArchiveRoots,
  hasArchivedRootMutation,
  resolveCodexSubdirRoot,
  snapshotArchivedRolloutRoots,
  statArchiveDirStamp,
  type PreScanArchiveSnapshots,
  type ResolvedRoot
} from './codex-rollout-archive-snapshot'

export type CodexForkIndexIncompleteReason =
  | 'readError'
  | 'emptyPlainWithCompressedSibling'
  | 'archiveRestoredDuringScan'

/**
 * One-shot stateless fork/attached-child reference index for explicit backfill sweeps.
 * Snapshots existing `archived_sessions/` filenames before walking `sessions/`, walks
 * `sessions/` to completion before resolving and walking `archived_sessions/`, ignores symlinks,
 * caches settled headers, and marks the scan incomplete whenever directory/header reads fail, an
 * empty/partial `.jsonl` sits beside a `.jsonl.zst` sibling, or archive state is unfinished or
 * restored mid-scan.
 */
export type CodexRolloutHistoryReferences = {
  /** Walks any root in `homes` not yet scanned in this sweep. False if scan is incomplete. */
  scan(homes: readonly string[]): Promise<boolean>
  /** Why `scan` returned false, so cleanup can record and log the exact keep reason. */
  getIncompleteReasons?(): Promise<readonly CodexForkIndexIncompleteReason[]>
  isReferenced(rolloutId: string): Promise<boolean>
  hasAttachedChild(threadId: string): Promise<boolean>
  forget(rolloutId: string, threadId?: string | null): Promise<FreedForkParents>
  save(): Promise<void>
}

type WalkOutcome = {
  complete: boolean
  topLevelReadFailed: boolean
  topLevelStamp: string | null
  topLevelRolloutNames: Set<string>
  nonFileTopLevelNames: Set<string>
  incompleteRolloutIds: Set<string>
}

export function createCodexRolloutHistoryReferences(
  cachePath: string,
  signal?: AbortSignal,
  hooks?: { onDirectoryListed?: (dir: string) => void }
): CodexRolloutHistoryReferences {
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
  const forks = createCodexRolloutForkLinks()

  const walkRoot = async (rootPath: string, isArchivedRoot: boolean): Promise<WalkOutcome> => {
    let complete = true
    let topLevelReadFailed = false
    let topLevelStamp: string | null = null
    const topLevelRolloutNames = new Set<string>()
    const nonFileTopLevelNames = new Set<string>()
    const incompleteRolloutIds = new Set<string>()
    const stack: string[] = [rootPath]
    while (stack.length > 0) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
      if (isArchivedRoot && dir === rootPath) {
        topLevelStamp = await statArchiveDirStamp(rootPath)
      }
      let entries: Dirent[]
      try {
        entries = await readdir(dir, { withFileTypes: true })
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
      const plainFiles = new Set<string>()
      const zstFiles = new Set<string>()
      for (const entry of entries) {
        if (!entry.isFile()) {
          if (isArchivedRoot && dir === rootPath) {
            nonFileTopLevelNames.add(entry.name)
          }
          continue
        }
        if (isArchivedRoot && dir === rootPath && codexPhysicalRolloutId(entry.name) !== null) {
          topLevelRolloutNames.add(entry.name)
        }
        if (entry.name.endsWith('.jsonl')) {
          plainFiles.add(entry.name)
        } else if (entry.name.endsWith('.jsonl.zst')) {
          zstFiles.add(entry.name)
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
        if (entry.name.endsWith('.jsonl.zst') && plainFiles.has(entry.name.slice(0, -4))) {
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
          if (entry.name.endsWith('.jsonl') && zstFiles.has(`${entry.name}.zst`)) {
            complete = false
            incompleteReasons.add('emptyPlainWithCompressedSibling')
            incompleteRolloutIds.add(rolloutId)
          } else if (isArchivedRoot) {
            // Archived entries that vanish or are unfinished after readdir may have been restored.
            complete = false
            incompleteReasons.add('archiveRestoredDuringScan')
            incompleteRolloutIds.add(rolloutId)
          }
          continue
        }
        seen.add(rolloutId)
        forks.link(rolloutId, header.base, header.attachedTo, threadId)
        await cache!.set(rolloutId, header.base, header.attachedTo)
      }
    }
    return {
      complete,
      topLevelReadFailed,
      topLevelStamp,
      topLevelRolloutNames,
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
    let complete = true
    const toWalk: string[] = []
    const finalPathByRawRoot = new Map<string, string | null>()
    for (const home of homes) {
      signal?.throwIfAborted()
      const rawRoot = join(home, subdir)
      const resolved = await resolveCodexSubdirRoot({
        home,
        subdir,
        resolvedRoots,
        onReadError: () => incompleteReasons.add('readError')
      })
      finalPathByRawRoot.set(rawRoot, resolved.kind === 'path' ? resolved.path : null)
      if (resolved.kind !== 'path') {
        if (resolved.kind === 'failed') {
          complete = false
        }
        continue
      }
      if (seenRootsInCall.has(resolved.path)) {
        continue
      }
      seenRootsInCall.add(resolved.path)
      const prior = scannedRoots.get(resolved.path)
      if (prior === undefined) {
        toWalk.push(resolved.path)
      } else if (!prior) {
        complete = false
      }
    }
    const isArchived = subdir === 'archived_sessions'
    for (const rootPath of toWalk) {
      const outcome = await walkRoot(rootPath, isArchived)
      let ok = outcome.complete
      if (
        isArchived &&
        !outcome.topLevelReadFailed &&
        hasArchivedRootMutation({
          before: archiveSnapshot?.snapshotsByPath.get(rootPath),
          afterStamp: outcome.topLevelStamp,
          afterRolloutNames: outcome.topLevelRolloutNames,
          nonFileTopLevelNames: outcome.nonFileTopLevelNames,
          incompleteRolloutIds: outcome.incompleteRolloutIds,
          seen
        })
      ) {
        ok = false
        incompleteReasons.add('archiveRestoredDuringScan')
      }
      scannedRoots.set(rootPath, ok)
      if (!ok) {
        complete = false
      }
    }
    if (isArchived && archiveSnapshot) {
      const unseenSwitched = findUnseenSwitchedArchiveRoots({
        archiveSnapshot,
        finalPathByRawRoot,
        seen
      })
      for (const prePath of unseenSwitched) {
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
