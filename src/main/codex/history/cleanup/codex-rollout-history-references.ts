import { createCodexRolloutForkLinks } from './codex-rollout-fork-links'
import type {
  CodexForkIndexIncompleteReason,
  CodexRolloutHistoryReferences
} from './codex-rollout-history-references-contract'
import {
  createCodexRolloutFolderRelists,
  readNewRolloutEntries,
  recentRolloutFolders
} from './codex-rollout-folder-relists'
import { loadCodexRolloutHistoryBaseCache } from './codex-rollout-history-base-cache'
import { walkCodexRolloutRoot, type CodexRolloutIndex } from './codex-rollout-root-walk'
import {
  findUnseenUnwalkedArchiveRoots,
  hasMissingPreScanArchivedRollout,
  resolveCodexSubdirRoots,
  snapshotArchivedRolloutRoots,
  type PreScanArchiveSnapshots,
  type ResolvedRoot
} from './codex-rollout-archive-snapshot'

export function createCodexRolloutHistoryReferences(
  cachePath: string,
  signal?: AbortSignal,
  hooks?: { onDirectoryListed?: (dir: string) => void }
): CodexRolloutHistoryReferences & Required<Pick<CodexRolloutHistoryReferences, 'refresh'>> {
  let pruned = false
  let warned = false
  const seen = new Set<string>()
  const incompleteReasons = new Set<CodexForkIndexIncompleteReason>()
  // Maps each real root path to whether its single DFS completed cleanly.
  const scannedRoots = new Map<string, boolean>()
  // Caches existing/failed root resolutions; absent roots are never cached so newly created
  // `archived_sessions/` dirs are still discovered after walking `sessions/`.
  const resolvedRoots = new Map<string, ResolvedRoot>()
  const linklessTopLevelNamesByRoot = new Map<string, ReadonlySet<string>>()
  const forks = createCodexRolloutForkLinks()
  // What the import folder needs: Orca deletes nothing there, so a delete never releases it.
  const importedForks = createCodexRolloutForkLinks()
  const relists = createCodexRolloutFolderRelists(signal)
  const onReadError = () => incompleteReasons.add('readError')

  const index: CodexRolloutIndex = {
    cache: undefined,
    archiveSnapshotIncomplete: false,
    seen,
    forks,
    incompleteReasons,
    relists,
    signal,
    hooks
  }

  const scanSubdirPhase = async (
    homes: readonly string[],
    imported: readonly string[],
    subdir: 'sessions' | 'archived_sessions',
    seenRootsInCall: Set<string>,
    archiveSnapshot?: PreScanArchiveSnapshots
  ): Promise<boolean> => {
    const resolve = (from: readonly string[]) =>
      resolveCodexSubdirRoots({ homes: from, subdir, resolvedRoots, onReadError, signal })
    const own = await resolve(homes)
    const resolved = await resolve([...homes, ...imported])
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
      const links = own.paths.has(rootPath) ? forks : importedForks
      const outcome = await walkCodexRolloutRoot(index, {
        rootPath,
        isArchivedRoot: isArchived,
        watchedFolders: watched,
        links
      })
      if (outcome.linklessTopLevelNames.size > 0) {
        linklessTopLevelNamesByRoot.set(rootPath, outcome.linklessTopLevelNames)
      }
      let ok = outcome.complete
      if (isArchived) {
        reconciledArchivedRoots.add(rootPath)
        if (!outcome.complete || outcome.topLevelReadFailed) {
          index.archiveSnapshotIncomplete = true
        }
        if (
          !outcome.topLevelReadFailed &&
          hasMissingPreScanArchivedRollout({
            before: archiveSnapshot?.snapshotsByPath.get(rootPath),
            linklessTopLevelNames: outcome.linklessTopLevelNames,
            incompleteRolloutIds: outcome.incompleteRolloutIds,
            seen
          })
        ) {
          ok = false
          index.archiveSnapshotIncomplete = true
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
        linklessTopLevelNamesByRoot,
        seen
      })
      for (const prePath of unseenUnwalked) {
        index.archiveSnapshotIncomplete = true
        scannedRoots.set(prePath, false)
        incompleteReasons.add('archiveRestoredDuringScan')
        complete = false
      }
    }
    return complete
  }

  return {
    scan: async (homes, imported = []) => {
      try {
        signal?.throwIfAborted()
        index.cache ??= await loadCodexRolloutHistoryBaseCache(cachePath)
        const seenRootsInCall = new Set<string>()
        const archiveSnapshot = await snapshotArchivedRolloutRoots({
          homes: [...homes, ...imported],
          resolvedRoots,
          scannedRoots,
          onIncomplete: (reason) => incompleteReasons.add(reason),
          signal
        })
        if (!archiveSnapshot.complete) {
          index.archiveSnapshotIncomplete = true
        }
        // Resolve and walk `sessions/` to completion BEFORE resolving `archived_sessions/`, so a
        // fork moved into a newly created `archived_sessions/` dir mid-scan is still discovered.
        const sessionsComplete = await scanSubdirPhase(homes, imported, 'sessions', seenRootsInCall)
        const archivedComplete = await scanSubdirPhase(
          homes,
          imported,
          'archived_sessions',
          seenRootsInCall,
          archiveSnapshot
        )
        const complete =
          !index.archiveSnapshotIncomplete &&
          archiveSnapshot.complete &&
          sessionsComplete &&
          archivedComplete
        if (complete && !pruned && seenRootsInCall.size > 0) {
          pruned = true
          index.cache.prune(seen)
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
        await index.cache?.save()
        throw error
      }
    },
    refresh: (homes, verifyOnly = false) =>
      relists.refresh(homes, scannedRoots, verifyOnly, async (path, archive, names) => {
        const entries = await readNewRolloutEntries(path, names, seen, signal)
        if (entries === null) {
          return false
        }
        const walked = await walkCodexRolloutRoot(index, {
          rootPath: path,
          isArchivedRoot: archive,
          refreshedEntries: entries,
          links: forks
        })
        return walked.complete
      }),
    getIncompleteReasons: async () => [...incompleteReasons],
    isReferenced: async (rolloutId) =>
      forks.isReferenced(rolloutId) || importedForks.isReferenced(rolloutId),
    hasAttachedChild: async (threadId) =>
      forks.hasAttachedChild(threadId) || importedForks.hasAttachedChild(threadId),
    forget: async (rolloutId, threadId) => {
      index.cache?.delete(rolloutId)
      seen.delete(rolloutId)
      return forks.forget(rolloutId, threadId)
    },
    save: async () => {
      await index.cache?.save()
    }
  }
}
