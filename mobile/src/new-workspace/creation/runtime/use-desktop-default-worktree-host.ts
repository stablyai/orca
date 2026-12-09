import { useState } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import type { NewWorktreeRuntimeSettings } from './new-worktree-agent-selection'

const cachedDefaultWorktreeHostByHostId = new Map<string, ExecutionHostId | null>()

/** Persists an accepted desktop settings reply so even a mid-open repoServer switch refreshes the cache. */
export function writeCachedDefaultWorktreeHost(
  hostId: string,
  defaultWorktreeHostId: ExecutionHostId | null
): void {
  cachedDefaultWorktreeHostByHostId.set(hostId, defaultWorktreeHostId)
}

/** Latches and caches the desktop host's defaultWorktreeHostId per hostId so repeat opens pick on frame 1. */
export function useDesktopDefaultWorktreeHost(hostId?: string): {
  defaultWorktreeHostId: ExecutionHostId | null
  settingsLoaded: boolean
  observeDesktopRuntime: (
    isDesktopClient: boolean,
    runtime: {
      defaultWorktreeHostLoaded: boolean
      defaultWorktreeHostAccepted: boolean
      defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
    }
  ) => void
} {
  const [defaultWorktreeHostId, setDefaultWorktreeHostId] = useState<ExecutionHostId | null>(() =>
    hostId ? (cachedDefaultWorktreeHostByHostId.get(hostId) ?? null) : null
  )
  const [settingsLoaded, setSettingsLoaded] = useState(() =>
    Boolean(hostId && cachedDefaultWorktreeHostByHostId.has(hostId))
  )

  function observeDesktopRuntime(
    isDesktopClient: boolean,
    runtime: {
      defaultWorktreeHostLoaded: boolean
      defaultWorktreeHostAccepted: boolean
      defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
    }
  ): void {
    if (!isDesktopClient || !runtime.defaultWorktreeHostLoaded) {
      return
    }
    if (!settingsLoaded) {
      setSettingsLoaded(true)
    }
    if (!runtime.defaultWorktreeHostAccepted) {
      return
    }
    const nextHostId = runtime.defaultWorktreeHostId ?? null
    if (nextHostId !== defaultWorktreeHostId) {
      setDefaultWorktreeHostId(nextHostId)
    }
  }

  return { defaultWorktreeHostId, settingsLoaded, observeDesktopRuntime }
}
