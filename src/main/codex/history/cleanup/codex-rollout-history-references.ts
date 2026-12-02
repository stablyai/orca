import { readdir, realpath } from 'node:fs/promises'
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

type ResolvedRoot = { kind: 'path'; path: string } | { kind: 'failed' }
type WalkOutcome = {
  complete: boolean
  topLevelReadFailed: boolean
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
  const seen = new Set<string>()
  const incompleteReasons = new Set<CodexForkIndexIncompleteReason>()
  // Maps each real root path to whether its single DFS completed cleanly.
  const scannedRoots = new Map<string, boolean>()
  // Caches existing/failed root resolutions; absent roots are never cached so newly created
  // `archived_sessions/` dirs are still discovered after walking `sessions/`.
  const resolvedRoots = new Map<string, ResolvedRoot>()
  const forks = createCodexRolloutForkLinks()

  const resolveSubdirRoot = async (
    home: string,
    subdir: 'sessions' | 'archived_sessions'
  ): Promise<ResolvedRoot | { kind: 'absent' }> => {
    const rawRoot = join(home, subdir)
    const cached = resolvedRoots.get(rawRoot)
    if (cached !== undefined) {
      return cached
    }
    try {
      const resolved: ResolvedRoot = { kind: 'path', path: await realpath(rawRoot) }
      resolvedRoots.set(rawRoot, resolved)
      return resolved
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return { kind: 'absent' }
      }
      const failed: ResolvedRoot = { kind: 'failed' }
      resolvedRoots.set(rawRoot, failed)
      incompleteReasons.add('readError')
      return failed
    }
  }

  // Names-only snapshot before walking `sessions/` so restores from `archived_sessions/` into an
  // already-walked `sessions/` directory are detected without per-entry stat/lstat calls.
  const snapshotArchivedRolloutNames = async (homes: readonly string[]) => {
    let complete = true
    const snapshots = new Map<string, readonly string[]>()
    for (const home of homes) {
      signal?.throwIfAborted()
      const resolved = await resolveSubdirRoot(home, 'archived_sessions')
      if (resolved.kind !== 'path') {
        if (resolved.kind === 'failed') {
          complete = false
        }
        continue
      }
      if (scannedRoots.has(resolved.path) || snapshots.has(resolved.path)) {
        continue
      }
      try {
        const names = await readdir(resolved.path)
        snapshots.set(
          resolved.path,
          names.filter((name) => codexPhysicalRolloutId(name) !== null)
        )
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ENOTDIR'
        ) {
          continue
        }
        scannedRoots.set(resolved.path, false)
        incompleteReasons.add(
          isDefinitiveAbsence(error) ? 'archiveRestoredDuringScan' : 'readError'
        )
        complete = false
      }
    }
    return { complete, snapshots }
  }

  const walkRoot = async (rootPath: string, isArchivedRoot: boolean): Promise<WalkOutcome> => {
    let complete = true
    let topLevelReadFailed = false
    const nonFileTopLevelNames = new Set<string>()
    const incompleteRolloutIds = new Set<string>()
    const stack: string[] = [rootPath]
    while (stack.length > 0) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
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
            // An archived entry that vanishes or is unfinished after readdir may have been restored.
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
    return { complete, topLevelReadFailed, nonFileTopLevelNames, incompleteRolloutIds }
  }

  const scanSubdirPhase = async (
    homes: readonly string[],
    subdir: 'sessions' | 'archived_sessions',
    seenRootsInCall: Set<string>,
    preScanArchivedNames?: ReadonlyMap<string, readonly string[]>
  ): Promise<boolean> => {
    let complete = true
    const toWalk: string[] = []
    for (const home of homes) {
      signal?.throwIfAborted()
      const resolved = await resolveSubdirRoot(home, subdir)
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
      if (isArchived && !outcome.topLevelReadFailed) {
        const missingPreScan = preScanArchivedNames?.get(rootPath)?.some((name) => {
          const id = codexPhysicalRolloutId(name)
          return (
            id !== null &&
            !seen.has(id) &&
            !outcome.nonFileTopLevelNames.has(name) &&
            !outcome.incompleteRolloutIds.has(id)
          )
        })
        if (missingPreScan) {
          ok = false
          incompleteReasons.add('archiveRestoredDuringScan')
        }
      }
      scannedRoots.set(rootPath, ok)
      if (!ok) {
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
        const archiveSnapshot = await snapshotArchivedRolloutNames(homes)
        // Resolve and walk `sessions/` to completion BEFORE resolving `archived_sessions/`, so a
        // fork moved into a newly created `archived_sessions/` dir mid-scan is still discovered.
        const sessionsComplete = await scanSubdirPhase(homes, 'sessions', seenRootsInCall)
        const archivedComplete = await scanSubdirPhase(
          homes,
          'archived_sessions',
          seenRootsInCall,
          archiveSnapshot.snapshots
        )
        const complete = archiveSnapshot.complete && sessionsComplete && archivedComplete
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
