// The file tree's catch-up for a WSL host's Windows-drive root, which the host never watches:
// one refresh per window focus, none while the distro is down, and no poller.
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useAppStore } from '@/store'
import {
  isUnwatchedWslHostDrivePath,
  isWslHostDistroDown
} from '@/lib/workspace/wsl-host-windows-drive-watch'
import type {
  FileExplorerTreeRefreshOptions,
  FileExplorerTreeRefreshOutcome
} from '@/lib/files/explorer/file-explorer-types'

export function useWindowsDriveFocusRefresh({
  worktreePath,
  runtimeEnvironmentId,
  paused = false,
  getLoadSession,
  refreshTreeRef
}: {
  worktreePath: string | null
  runtimeEnvironmentId: string | null | undefined
  paused?: boolean
  getLoadSession: () => number
  refreshTreeRef: RefObject<
    (options?: FileExplorerTreeRefreshOptions) => Promise<FileExplorerTreeRefreshOutcome>
  >
}): void {
  const active = useAppStore((s) =>
    isUnwatchedWslHostDrivePath(s, runtimeEnvironmentId, worktreePath)
  )
  const pausedRef = useRef(paused)
  const getLoadSessionRef = useRef(getLoadSession)
  const pendingSessionRef = useRef<number | null>(null)
  const activeRunRef = useRef<Promise<unknown> | null>(null)

  useLayoutEffect(() => {
    pausedRef.current = paused
    getLoadSessionRef.current = getLoadSession
  })

  const runRefresh = useCallback(() => {
    // A stopped distro keeps the last tree: reading would fail into an error, or wake it.
    if (
      activeRunRef.current !== null ||
      isWslHostDistroDown(useAppStore.getState(), runtimeEnvironmentId)
    ) {
      return
    }
    const run = refreshTreeRef.current()
    activeRunRef.current = run
    void run
      .catch(() => undefined)
      .finally(() => {
        if (activeRunRef.current === run) {
          activeRunRef.current = null
        }
      })
  }, [refreshTreeRef, runtimeEnvironmentId])

  useEffect(() => {
    pendingSessionRef.current = null
    activeRunRef.current = null
    if (!active || !worktreePath) {
      return
    }
    const onFocus = (): void => {
      if (isWslHostDistroDown(useAppStore.getState(), runtimeEnvironmentId)) {
        return
      }
      if (pausedRef.current) {
        pendingSessionRef.current = getLoadSessionRef.current()
        return
      }
      runRefresh()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      pendingSessionRef.current = null
      activeRunRef.current = null
      window.removeEventListener('focus', onFocus)
    }
  }, [active, worktreePath, runtimeEnvironmentId, runRefresh])

  useEffect(() => {
    if (!active || paused || pendingSessionRef.current === null) {
      return
    }
    const session = pendingSessionRef.current
    pendingSessionRef.current = null
    if (session === getLoadSessionRef.current()) {
      runRefresh()
    }
  }, [active, paused, runRefresh])
}
