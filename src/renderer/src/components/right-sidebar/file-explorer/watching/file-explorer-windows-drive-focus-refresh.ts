// The file tree's catch-up for a WSL host's Windows-drive root, which the host never watches:
// one refresh per window focus, none while the distro is down, and no poller.
import { useEffect, type RefObject } from 'react'
import { useAppStore } from '@/store'
import {
  isUnwatchedWslHostDrivePath,
  isWslHostDistroDown
} from '@/lib/workspace/wsl-host-windows-drive-watch'
import type {
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome
} from '@/lib/files/explorer/file-explorer-types'

/** Refreshes once per window focus, skipping a focus that lands while one is still running. */
export function bindWindowsDriveFocusRefresh(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  refresh: () => Promise<unknown>
): () => void {
  let running = false
  const onFocus = (): void => {
    if (running) {
      return
    }
    running = true
    void refresh()
      .catch(() => undefined)
      .finally(() => {
        running = false
      })
  }
  target.addEventListener('focus', onFocus)
  return () => target.removeEventListener('focus', onFocus)
}

export function useWindowsDriveFocusRefresh({
  worktreePath,
  runtimeEnvironmentId,
  refreshTreeRef
}: {
  worktreePath: string | null
  runtimeEnvironmentId: string | null | undefined
  refreshTreeRef: RefObject<
    (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  >
}): void {
  const active = useAppStore((s) =>
    isUnwatchedWslHostDrivePath(s, runtimeEnvironmentId, worktreePath)
  )
  useEffect(() => {
    if (!active) {
      return
    }
    return bindWindowsDriveFocusRefresh(window, async () => {
      // A stopped distro keeps the last tree: reading would fail into an error, or wake it.
      if (isWslHostDistroDown(useAppStore.getState(), runtimeEnvironmentId)) {
        return
      }
      await refreshTreeRef.current()
    })
  }, [active, refreshTreeRef, runtimeEnvironmentId])
}
