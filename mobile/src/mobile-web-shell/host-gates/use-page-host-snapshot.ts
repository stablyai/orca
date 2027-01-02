import { pairedPeerFingerprint } from '../../transport/encryption/paired-peer-fingerprint'
import { useCallback, useEffect, useRef, useState } from 'react'
import { loadHosts } from '../../host-catalog/host-store'
import type { BridgeInitHost } from '../bridge/protocol/bridge-envelope'
import {
  hydrateMirroredStorage,
  retainMirroredStorage,
  readMirroredKeyOrStore,
  readMirroredStorage,
  writeMirroredStorage
} from '../../storage/mirrored-storage-keys'
import {
  isHostWorkspaceStorageKey,
  isPageStorageKey,
  isPageStorageKeyForRoute,
  pageRouteWorkspace,
  pageStorageEntriesForInit,
  pageStorageKeysForRoute,
  type PageStorageForInit
} from '../page-storage/page-storage-keys'
import {
  TERMINAL_DISPLAY_MODES_STORAGE_KEY,
  mergeTerminalDisplayModesForHostArea,
  mergeTerminalDisplayModesForWorkspace
} from '../../storage/terminal-display-mode-preferences'

export type PageHostSnapshot = {
  host: BridgeInitHost
}

type PageHostSnapshotView = {
  snapshot: PageHostSnapshot | null
  // Report rejected native-store reads; no host can answer ready and nothing retries this read automatically.
  unreadable: boolean
  retry: () => void
  // Keep init synchronous from a mirror updated by native writers and refreshed from the store.
  readStorage: () => PageStorageForInit
  refreshStorage: () => Promise<void>
  writeStorage: (key: string, value: string | null) => void
  readWorkspaceKey: (key: string) => Promise<string | null>
}

// Read native profile/storage into init because web SecureStore is empty and localStorage is disabled/session-scoped. Refresh keys for every init; profile identity stays fixed for the mount.
export function usePageHostSnapshot(
  hostId: string,
  routePathname: string,
  hostArea = false
): PageHostSnapshotView {
  const [snapshot, setSnapshot] = useState<PageHostSnapshot | null>(null)
  const [unreadable, setUnreadable] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const releaseStorageRef = useRef<(() => void) | null>(null)

  // Apply the shell allowlist on every read/refresh; unrelated mirrored app state must never cross.
  const refreshStorage = useCallback(async (): Promise<void> => {
    await hydrateMirroredStorage(pageStorageKeysForRoute(hostId, routePathname))
  }, [hostId, routePathname])

  useEffect(() => {
    let stale = false
    const keys = pageStorageKeysForRoute(hostId, routePathname)
    // Retain the next route before releasing the last so shared host-wide keys stay mirrored across route changes.
    const releaseStorage = retainMirroredStorage(keys)
    releaseStorageRef.current?.()
    releaseStorageRef.current = releaseStorage
    setSnapshot(null)
    setUnreadable(false)
    // Wait for profile and storage together; a fast profile would otherwise build a host that primes empty preferences.
    void Promise.all([hydrateMirroredStorage(keys), loadHosts()]).then(
      ([storageLoaded, hosts]) => {
        if (stale) {
          return
        }
        if (!storageLoaded) {
          setUnreadable(true)
          return
        }
        const found = hosts.find((profile) => profile.id === hostId)
        setSnapshot(
          found
            ? {
                host: {
                  id: found.id,
                  pairedPeerFingerprint: pairedPeerFingerprint(found.publicKeyB64),
                  name: found.name,
                  ...(found.personalName !== undefined ? { personalName: found.personalName } : {}),
                  ...(found.lastKnownMachineName !== undefined
                    ? { lastKnownMachineName: found.lastKnownMachineName }
                    : {}),
                  ...(found.lastKnownHostPlatform !== undefined
                    ? { lastKnownHostPlatform: found.lastKnownHostPlatform }
                    : {}),
                  endpoint: found.endpoint,
                  lastConnected: found.lastConnected
                }
              }
            : null
        )
      },
      () => {
        // Failed keychain reads neither prove host removal nor retry themselves; report failure instead of leaving ready unanswered.
        if (!stale) {
          setUnreadable(true)
        }
      }
    )
    return () => {
      stale = true
    }
  }, [hostId, routePathname, readAttempt])

  useEffect(
    () => () => {
      releaseStorageRef.current?.()
      releaseStorageRef.current = null
    },
    []
  )

  const writeStorage = useCallback(
    (key: string, value: string | null): void => {
      // Recheck the allowlist so the mirror cannot temporarily expose values its next refresh drops.
      if (!isPageStorageKeyForRoute(key, hostId, routePathname, hostArea)) {
        return
      }
      if (key === TERMINAL_DISPLAY_MODES_STORAGE_KEY) {
        const workspace = pageRouteWorkspace(routePathname)
        const existing = readMirroredStorage([key])[key] ?? null
        if (workspace && workspace.hostId === hostId) {
          writeMirroredStorage(
            key,
            mergeTerminalDisplayModesForWorkspace(
              existing,
              value,
              workspace.hostId,
              workspace.worktreeId
            )
          )
        } else if (hostArea) {
          writeMirroredStorage(key, mergeTerminalDisplayModesForHostArea(existing, value, hostId))
        }
        return
      }
      writeMirroredStorage(key, value)
    },
    [hostArea, hostId, routePathname]
  )

  const readWorkspaceKey = useCallback(
    async (key: string): Promise<string | null> => {
      if (!hostArea || !isPageStorageKey(key) || !isHostWorkspaceStorageKey(key, hostId)) {
        throw new Error('this page may not read that key')
      }
      // Update the map before async persistence so init sees shell-side writes immediately.
      return readMirroredKeyOrStore(key)
    },
    [hostArea, hostId]
  )

  return {
    snapshot,
    unreadable,
    retry: useCallback(() => setReadAttempt((attempt) => attempt + 1), []),
    readStorage: useCallback(() => {
      // Bound values here or one oversized preference rejects all of init; report omissions so defaulted preferences are diagnosable.
      const held = readMirroredStorage(pageStorageKeysForRoute(hostId, routePathname))
      const { entries, dropped, oversize } = pageStorageEntriesForInit(held)
      if (dropped.length > 0) {
        console.warn('[web-shell] a stored value is too large for the page', { keys: dropped })
      }
      // Tell the page which oversized values are missing so it cannot replace unseen contents.
      return { storage: entries, storageOversize: oversize }
    }, [hostId, routePathname]),
    refreshStorage,
    writeStorage,
    readWorkspaceKey
  }
}
