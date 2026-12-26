import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import { canonicalizeFileExplorerWatchPath } from '@/lib/files/explorer/file-explorer-watch-path'
import type { BatchPathFate } from './file-explorer-watcher-reconcile'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  MAX_BUFFERED_FILE_WATCH_EVENTS,
  type FileWatchEventBuffer
} from '../../../../../../shared/file-watch/filesystem-watch-event-buffer'

export const isRemoval = (event: FsChangeEvent): boolean =>
  event.kind === 'delete' || (event.kind === 'rename' && Boolean(event.oldAbsolutePath))

/**
 * Buffers events received while rows must not move; returns whether a full refresh is owed.
 * Once a full refresh is owed, only removals are kept, for the cleanup a relist cannot do. At most
 * 5,000 buffered removals are kept; removals past that fall back to the full refresh, which relists
 * the root and expanded dirs but leaves collapsed subtrees, reveals and selections past the cap
 * without immediate cleanup (collapsed listings are marked stale and reread on expand).
 */
export function deferFileExplorerWatchEvents(
  deferred: FileWatchEventBuffer,
  latched: boolean,
  events: readonly FsChangeEvent[],
  catchUp: boolean
): boolean {
  // Overflow is stripped before the capacity test so the buffer never collapses to one overflow.
  const nonOverflow = events.filter((event) => event.kind !== 'overflow')
  const needsFullRefresh =
    latched ||
    catchUp ||
    nonOverflow.length !== events.length ||
    deferred.size + nonOverflow.length > MAX_BUFFERED_FILE_WATCH_EVENTS
  if (!needsFullRefresh) {
    deferred.push(nonOverflow)
    return false
  }
  if (!latched) {
    deferred.push(deferred.take().filter(isRemoval))
  }
  deferred.push(
    nonOverflow.filter(isRemoval).slice(0, MAX_BUFFERED_FILE_WATCH_EVENTS - deferred.size)
  )
  return true
}

/** Removals survive overflow compaction; keep the last evidence for the displayed dir too. */
export function getDeferredDisplayRootFate(
  events: readonly FsChangeEvent[],
  worktreePath: string,
  displayRoot: string
): BatchPathFate {
  let fate: BatchPathFate = 'untouched'
  for (const event of events) {
    const removed =
      event.kind === 'delete'
        ? event.absolutePath
        : event.kind === 'rename'
          ? event.oldAbsolutePath
          : undefined
    const removedPath = removed && canonicalizeFileExplorerWatchPath(worktreePath, removed)
    if (removedPath && isPathInsideOrEqual(removedPath, displayRoot)) {
      fate = 'removed'
    }
    if (event.kind === 'create' || event.kind === 'rename') {
      const createdPath = canonicalizeFileExplorerWatchPath(worktreePath, event.absolutePath)
      if (
        createdPath &&
        (isPathInsideOrEqual(displayRoot, createdPath) ||
          (event.kind === 'create' &&
            fate === 'untouched' &&
            isPathInsideOrEqual(createdPath, displayRoot)))
      ) {
        fate = 'recreated'
      }
    }
  }
  return fate
}
