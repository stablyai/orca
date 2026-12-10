// A WSL host never watches a Windows-drive (drvfs) root: inotify there misses edits made from
// Windows. The tree catches up when the user comes back to the window instead; no poller.
import { useEffect, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome
} from '../tree/file-explorer-types'

/** `/mnt/<letter>` or below: the default automount spelling of a Windows drive in a distro. */
export function isWindowsDriveMountPath(path: string): boolean {
  return /^\/mnt\/[A-Za-z](?:\/|$)/.test(path)
}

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
  const onWslHost = useAppStore((s) =>
    s.runtimeEnvironments.some(
      (environment) =>
        environment.id === runtimeEnvironmentId && isWslHostRuntimeEnvironment(environment)
    )
  )
  const active = onWslHost && worktreePath !== null && isWindowsDriveMountPath(worktreePath)
  useEffect(() => {
    if (!active) {
      return
    }
    return bindWindowsDriveFocusRefresh(window, () => refreshTreeRef.current())
  }, [active, refreshTreeRef])
}
