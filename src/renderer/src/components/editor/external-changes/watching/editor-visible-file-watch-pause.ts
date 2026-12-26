import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  forgetLocalWatchRoot,
  noteLocalWatchRootHeld,
  setLocalWatchRequestFailed
} from '@/lib/editor/external-changes/editor-watch-pause-store'

type PausableFileWatch = { target: { documentPath: string }; unavailable: boolean }

export function markFileWatchUnavailable(held: PausableFileWatch): void {
  held.unavailable = true
  // Why a held root: the deepest held root decides the file's paused state, so the header's reload control shows.
  noteLocalWatchRootHeld(held.target.documentPath)
  setLocalWatchRequestFailed(held.target.documentPath, true)
}

/** Clears a released watch's paused state unless another failed watch still shows the same file. */
export function forgetUnavailableFileWatch(
  released: PausableFileWatch,
  remaining: Iterable<PausableFileWatch>
): void {
  if (!released.unavailable) {
    return
  }
  const path = released.target.documentPath
  const pathKey = normalizeRuntimePathForComparison(path)
  const stillFailed = [...remaining].some(
    (h) => h.unavailable && normalizeRuntimePathForComparison(h.target.documentPath) === pathKey
  )
  if (!stillFailed) {
    forgetLocalWatchRoot(path)
  }
}
