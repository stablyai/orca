import { useEffect, useRef, useState, type RefObject } from 'react'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { shouldIncludeQuickOpenPath } from '#shared/quick-open/quick-open-filter'

const TYPING_PAUSE_MS = 300

/** Marks a reused listing stale when its files change, and asks for a reload once typing pauses. */
export function useStaleFileListReload({
  enabled,
  rootPath,
  files,
  listed,
  query
}: {
  /** On while one listing answers every query. */
  enabled: boolean | undefined
  rootPath: string | null
  files: readonly string[]
  /** The listing has loaded and no other is on its way. */
  listed: boolean
  query: string | undefined
}): { reloads: number; staleRef: RefObject<boolean> } {
  const [reloads, setReloads] = useState(0)
  const staleRef = useRef(false)

  useEffect(() => {
    if (!enabled || !rootPath) {
      return
    }
    const names = new Set(files)
    const onChange = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
      for (const { kind, absolutePath } of event.detail.payload.events) {
        const path = relativePathInsideRoot(rootPath, absolutePath)
        // An atomic save creates a listed path, and a new file can arrive as an update.
        const mayChangeNames = path !== null && (kind === 'delete' || !names.has(path))
        if (!mayChangeNames || !shouldIncludeQuickOpenPath(path)) {
          continue
        }
        staleRef.current = true
        if (kind === 'delete') {
          // Why: a deleted file can come back before the next listing lands.
          names.clear()
        }
      }
    }
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onChange)
    return () => window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onChange)
  }, [enabled, files, rootPath])

  // Wait for a pause in typing: a change can be reported just after the last key.
  useEffect(() => {
    if (!enabled || !listed) {
      return
    }
    const timer = window.setTimeout(() => {
      if (staleRef.current) {
        setReloads((count) => count + 1)
      }
    }, TYPING_PAUSE_MS)
    return () => window.clearTimeout(timer)
  }, [enabled, listed, query])

  return { reloads, staleRef }
}
