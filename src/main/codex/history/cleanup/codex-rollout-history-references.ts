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

/**
 * One-shot stateless fork/attached-child reference index for explicit backfill sweeps.
 * Scans `sessions/` then `archived_sessions/` once per real root across owned homes, ignores
 * symlinks, skips unreadable/empty/vanished files per file without aborting, and caches settled
 * immutable rollout headers across runs.
 */
export type CodexRolloutHistoryReferences = {
  /** Walks any root in `homes` not yet scanned in this sweep. False only if a dir could not be listed. */
  scan(homes: readonly string[]): Promise<boolean>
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
  // Maps each real root path to whether its single DFS completed cleanly (no unreadable dirs).
  const scannedRoots = new Map<string, boolean>()
  // Caches raw `<home>/<subdir>` -> resolved real path, absent, or failed to avoid per-target realpath.
  const resolvedRoots = new Map<
    string,
    { kind: 'path'; path: string } | { kind: 'absent' } | { kind: 'failed' }
  >()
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
        }
        continue
      }
      hooks?.onDirectoryListed?.(dir)
      const plainFiles = new Set<string>()
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          plainFiles.add(entry.name)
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
        if (!header.settled) {
          continue
        }
        seen.add(rolloutId)
        forks.link(rolloutId, header.base, header.attachedTo, threadId)
        await cache!.set(rolloutId, header.base, header.attachedTo)
      }
    }
    return complete
  }

  return {
    scan: async (homes) => {
      try {
        signal?.throwIfAborted()
        cache ??= await loadCodexRolloutHistoryBaseCache(cachePath)
        let complete = true
        const toWalk: string[] = []
        const seenRootsInCall = new Set<string>()
        // Scan `sessions/` before `archived_sessions/` so a fork archived mid-scan is caught in archive.
        for (const subdir of ['sessions', 'archived_sessions'] as const) {
          for (const home of homes) {
            signal?.throwIfAborted()
            const rawRoot = join(home, subdir)
            let resolved = resolvedRoots.get(rawRoot)
            if (resolved === undefined) {
              try {
                resolved = { kind: 'path', path: await realpath(rawRoot) }
              } catch (error) {
                resolved = isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'failed' }
              }
              resolvedRoots.set(rawRoot, resolved)
            }
            if (resolved.kind === 'absent') {
              continue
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
        }
        for (const rootPath of toWalk) {
          const ok = await walkRoot(rootPath)
          scannedRoots.set(rootPath, ok)
          if (!ok) {
            complete = false
          }
        }
        if (complete && !pruned && seenRootsInCall.size > 0) {
          pruned = true
          cache.prune(seen)
        }
        if (!complete && !warned) {
          warned = true
          console.warn(
            '[workspace-cleanup] Some Codex rollout directories could not be listed; keeping forks'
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
