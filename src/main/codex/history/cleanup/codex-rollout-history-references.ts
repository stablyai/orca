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

export type CodexForkIndexIncompleteReason = 'readError' | 'emptyPlainWithCompressedSibling'

/**
 * One-shot stateless fork/attached-child reference index for explicit backfill sweeps.
 * Walks `sessions/` to completion before resolving and walking `archived_sessions/`, ignores
 * symlinks, caches settled headers, and marks the scan incomplete whenever directory/header reads
 * fail or an empty/partial `.jsonl` sits beside a `.jsonl.zst` sibling.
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
  const resolvedRoots = new Map<string, { kind: 'path'; path: string } | { kind: 'failed' }>()
  const forks = createCodexRolloutForkLinks()

  const walkRoot = async (rootPath: string): Promise<boolean> => {
    let complete = true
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
          incompleteReasons.add('readError')
        }
        continue
      }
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
          continue
        }
        if (header.kind === 'unfinished') {
          // Never re-read the compressed copy: keep rollouts when an unfinished plain file sits
          // beside a `.jsonl.zst` sibling that may hold settled fork links.
          if (entry.name.endsWith('.jsonl') && zstFiles.has(`${entry.name}.zst`)) {
            complete = false
            incompleteReasons.add('emptyPlainWithCompressedSibling')
          }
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
        } catch (error) {
          if (isDefinitiveAbsence(error)) {
            continue
          }
          resolved = { kind: 'failed' }
          resolvedRoots.set(rawRoot, resolved)
          incompleteReasons.add('readError')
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
      const ok = await walkRoot(rootPath)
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
