import { useCallback, useEffect, useState } from 'react'
import { hostSnapshotAffirmsClientHostedPages } from '../../../../src/shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { SessionTabsResult } from './mobile-session-tabs'
import { confirmsMirroredTabSelection } from './session-tab-snapshot-gate'

export type AuthoritativeBrowserSnapshot = {
  hostId: string | undefined
  worktreeId: string
  revision: number
  epoch: string | null
  version: number
}

// Held outside React state so authoritative snapshots that leave sessionTabs identical do not re-render the session.
function createAuthoritativeBrowserSnapshotStore() {
  let latest: AuthoritativeBrowserSnapshot | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => latest,
    set: (next: AuthoritativeBrowserSnapshot) => {
      latest = next
      for (const listener of listeners) {
        listener()
      }
    },
    resetForScope: (nextHostId: string | undefined, nextWorktreeId: string) => {
      if (latest && (latest.hostId !== nextHostId || latest.worktreeId !== nextWorktreeId)) {
        latest = null
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

export function useAuthoritativeBrowserSnapshot(hostId: string | undefined, worktreeId: string) {
  const [store] = useState(createAuthoritativeBrowserSnapshotStore)
  useEffect(() => {
    store.resetForScope(hostId, worktreeId)
  }, [hostId, store, worktreeId])
  const record = useCallback(
    (result: SessionTabsResult, revision: number) => {
      if (
        hostSnapshotAffirmsClientHostedPages(result) &&
        confirmsMirroredTabSelection(result.publicationEpoch)
      ) {
        store.set({
          hostId,
          worktreeId,
          revision,
          epoch: result.publicationEpoch ?? null,
          version: result.snapshotVersion
        })
      }
    },
    [hostId, store, worktreeId]
  )
  const getAuthoritativeBrowserSnapshot = useCallback((): AuthoritativeBrowserSnapshot | null => {
    const current = store.get()
    if (!current || current.hostId !== hostId || current.worktreeId !== worktreeId) {
      return null
    }
    return current
  }, [hostId, store, worktreeId])
  return {
    record,
    getAuthoritativeBrowserSnapshot,
    subscribeAuthoritativeBrowserSnapshot: store.subscribe
  }
}
