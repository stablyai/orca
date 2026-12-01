import { readdir, realpath, stat } from 'node:fs/promises'
import type { BigIntStats, Dirent } from 'node:fs'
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
import { createRolloutDirectoryFreshness } from './codex-rollout-directory-freshness'

/**
 * One-shot stateless fork/attached-child reference index for explicit backfill sweeps.
 * Walks `sessions/` to completion before resolving and walking `archived_sessions/`, ignores
 * symlinks, caches settled headers, falls back to `.jsonl.zst` siblings when `.jsonl` is empty
 * or unreadable, and guards each deletion with O(1) directory-freshness checks in both roots.
 */
export type CodexRolloutHistoryReferences = {
  /** Walks any root in `homes` not yet scanned in this sweep. False if a dir or header read erred. */
  scan(homes: readonly string[]): Promise<boolean>
  isReferenced(rolloutId: string): Promise<boolean>
  hasAttachedChild(threadId: string): Promise<boolean>
  /** O(1) bounded check before deleting a parent; false if either root changed or is uncertain. */
  isParentSafeToDelete?(homes: readonly string[], targetFilePath: string): Promise<boolean>
  /** Refreshes directory freshness after cleanup unlinks a file from `dirPath`. */
  noteUnlinked?(dirPath: string): Promise<void>
  forget(rolloutId: string, threadId?: string | null): Promise<FreedForkParents>
  save(): Promise<void>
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
  const listedIds = new Set<string>()
  const freshness = createRolloutDirectoryFreshness()
  // Maps each real root path to whether its single DFS completed cleanly.
  const scannedRoots = new Map<string, boolean>()
  // Caches existing/failed root resolutions; absent roots are never cached so newly created
  // `archived_sessions/` dirs are still discovered after walking `sessions/`.
  const resolvedRoots = new Map<string, { kind: 'path'; path: string } | { kind: 'failed' }>()
  const forks = createCodexRolloutForkLinks()

  const walkRoot = async (rootPath: string, kind: 'sessions' | 'archived'): Promise<boolean> => {
    let complete = true
    const stack: string[] = [rootPath]
    while (stack.length > 0) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
      let dirStat: BigIntStats
      let entries: Dirent[]
      try {
        dirStat = await stat(dir, { bigint: true })
        entries = await readdir(dir, { withFileTypes: true })
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          complete = false
        }
        continue
      }
      freshness.recordWalked(dir, kind, dirStat, entries.length)
      hooks?.onDirectoryListed?.(dir)
      const plainFiles = new Set<string>()
      const zstFiles = new Set<string>()
      for (const entry of entries) {
        if (!entry.isFile()) {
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
        // Prefer plain `.jsonl` first, falling back to `.jsonl.zst` below if plain is unfinished/errored.
        if (entry.name.endsWith('.jsonl.zst') && plainFiles.has(entry.name.slice(0, -4))) {
          continue
        }
        const rolloutId = codexPhysicalRolloutId(entry.name)
        if (!rolloutId) {
          continue
        }
        listedIds.add(rolloutId)
        if (seen.has(rolloutId)) {
          continue
        }
        const threadId = codexRolloutThreadId(entry.name)
        const cached = cache!.get(rolloutId)
        if (cached !== undefined) {
          seen.add(rolloutId)
          forks.link(rolloutId, cached.base, cached.attachedTo, threadId)
          continue
        }
        let header = await readRolloutHeader(fullPath, signal)
        if (
          header.kind !== 'settled' &&
          entry.name.endsWith('.jsonl') &&
          zstFiles.has(`${entry.name}.zst`)
        ) {
          const sibling = await readRolloutHeader(join(dir, `${entry.name}.zst`), signal)
          if (sibling.kind === 'settled') {
            header = sibling
          } else {
            // Both `.jsonl` and `.jsonl.zst` exist and neither settled: unsure, keep parents.
            complete = false
            continue
          }
        }
        if (header.kind === 'error') {
          complete = false
          continue
        }
        if (header.kind === 'unfinished') {
          continue
        }
        seen.add(rolloutId)
        forks.link(rolloutId, header.base, header.attachedTo, threadId)
        await cache!.set(rolloutId, header.base, header.attachedTo)
      }
    }
    return complete
  }

  const scanSubdirPhase = async (
    homes: readonly string[],
    subdir: 'sessions' | 'archived_sessions',
    seenRootsInCall: Set<string>
  ): Promise<boolean> => {
    const kind = subdir === 'sessions' ? 'sessions' : 'archived'
    let complete = true
    const toWalk: string[] = []
    for (const home of homes) {
      signal?.throwIfAborted()
      const rawRoot = join(home, subdir)
      let resolved = resolvedRoots.get(rawRoot)
      if (resolved === undefined) {
        try {
          resolved = { kind: 'path', path: await realpath(rawRoot) }
          resolvedRoots.set(rawRoot, resolved)
          freshness.recordAlias(rawRoot, resolved.path)
        } catch (error) {
          if (isDefinitiveAbsence(error)) {
            freshness.recordAbsent(rawRoot)
            continue
          }
          resolved = { kind: 'failed' }
          resolvedRoots.set(rawRoot, resolved)
        }
      }
      if (resolved.kind === 'failed') {
        complete = false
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
    for (const rootPath of toWalk) {
      const ok = await walkRoot(rootPath, kind)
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
        // Resolve and walk `sessions/` to completion BEFORE resolving `archived_sessions/`, so a
        // fork moved into a newly created `archived_sessions/` dir mid-scan is still discovered.
        const sessionsComplete = await scanSubdirPhase(homes, 'sessions', seenRootsInCall)
        const archivedComplete = await scanSubdirPhase(homes, 'archived_sessions', seenRootsInCall)
        const complete = sessionsComplete && archivedComplete
        if (complete && !pruned && seenRootsInCall.size > 0) {
          pruned = true
          cache.prune(seen)
        }
        if (!complete && !warned) {
          warned = true
          console.warn(
            '[workspace-cleanup] Some Codex rollout directories or headers could not be read; keeping forks'
          )
        }
        return complete
      } catch (error) {
        await cache?.save()
        throw error
      }
    },
    isReferenced: async (rolloutId) => forks.isReferenced(rolloutId),
    hasAttachedChild: async (threadId) => forks.hasAttachedChild(threadId),
    isParentSafeToDelete: (homes, targetFilePath) =>
      freshness.isSafeForCandidate(homes, targetFilePath, listedIds, {
        includeSessions: true,
        signal
      }),
    noteUnlinked: (dirPath) => freshness.noteUnlinked(dirPath),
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
