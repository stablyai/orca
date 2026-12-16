import { useCallback, useState, useSyncExternalStore } from 'react'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import type { NewWorktreeRuntimeSettings } from './new-worktree-agent-selection'

const cachedDefaultWorktreeHostByHostId = new Map<string, ExecutionHostId | null>()
const latestDefaultWorktreeHostReadByHostId = new Map<string, number>()
const defaultWorktreeHostListeners = new Map<string, Set<() => void>>()

function subscribeDefaultWorktreeHost(
  hostId: string | undefined,
  listener: () => void
): () => void {
  if (!hostId) {
    return () => {}
  }
  let listeners = defaultWorktreeHostListeners.get(hostId)
  if (!listeners) {
    listeners = new Set()
    defaultWorktreeHostListeners.set(hostId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && defaultWorktreeHostListeners.get(hostId) === listeners) {
      defaultWorktreeHostListeners.delete(hostId)
    }
  }
}

/** Reserves a monotonic token for a desktop settings.get read so an older reply cannot overwrite a newer one. */
export function beginDefaultWorktreeHostRead(hostId: string): number {
  const next = (latestDefaultWorktreeHostReadByHostId.get(hostId) ?? 0) + 1
  latestDefaultWorktreeHostReadByHostId.set(hostId, next)
  return next
}

/** Persists an accepted desktop settings reply so even a mid-open repoServer switch refreshes open forms and cache. */
export function writeCachedDefaultWorktreeHost(
  hostId: string,
  defaultWorktreeHostId: ExecutionHostId | null,
  readToken?: number
): void {
  if (
    readToken !== undefined &&
    readToken < (latestDefaultWorktreeHostReadByHostId.get(hostId) ?? 0)
  ) {
    return
  }
  if (
    cachedDefaultWorktreeHostByHostId.has(hostId) &&
    cachedDefaultWorktreeHostByHostId.get(hostId) === defaultWorktreeHostId
  ) {
    return
  }
  cachedDefaultWorktreeHostByHostId.set(hostId, defaultWorktreeHostId)
  defaultWorktreeHostListeners.get(hostId)?.forEach((listener) => listener())
}

/** Latches and caches the desktop host's defaultWorktreeHostId per hostId so repeat opens pick on frame 1. */
export function useDesktopDefaultWorktreeHost(hostId?: string): {
  defaultWorktreeHostId: ExecutionHostId | null
  preferredProjectHostId: ExecutionHostId | null
  recordPickedRepo: (repo: MobileWorkspaceRepo) => void
  observeDesktopRuntime: (
    isDesktopClient: boolean,
    runtime: {
      defaultWorktreeHostAccepted: boolean
      defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
    }
  ) => void
} {
  const subscribe = useCallback(
    (listener: () => void) => subscribeDefaultWorktreeHost(hostId, listener),
    [hostId]
  )
  const getSnapshot = useCallback(
    () => (hostId ? (cachedDefaultWorktreeHostByHostId.get(hostId) ?? null) : null),
    [hostId]
  )
  const cachedDefaultHostId = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const [unkeyedDefaultHostId, setUnkeyedDefaultHostId] = useState<ExecutionHostId | null>(null)
  const [pickedHostId, setPickedHostId] = useState<ExecutionHostId | null>(null)
  const defaultWorktreeHostId = hostId ? cachedDefaultHostId : unkeyedDefaultHostId

  function recordPickedRepo(repo: MobileWorkspaceRepo): void {
    setPickedHostId(getRepoExecutionHostId(repo))
  }

  function observeDesktopRuntime(
    isDesktopClient: boolean,
    runtime: {
      defaultWorktreeHostAccepted: boolean
      defaultWorktreeHostId: NewWorktreeRuntimeSettings['defaultWorktreeHostId']
    }
  ): void {
    if (hostId || !isDesktopClient || !runtime.defaultWorktreeHostAccepted) {
      return
    }
    const nextHostId = runtime.defaultWorktreeHostId ?? null
    if (nextHostId !== unkeyedDefaultHostId) {
      setUnkeyedDefaultHostId(nextHostId)
    }
  }

  return {
    defaultWorktreeHostId,
    preferredProjectHostId: pickedHostId ?? defaultWorktreeHostId,
    recordPickedRepo,
    observeDesktopRuntime
  }
}
