import { useEffect, useMemo, useState } from 'react'
import {
  hydrateMirroredStorage,
  readMirroredStorage,
  retainMirroredStorage,
  writeMirroredStorage
} from '../../storage/mirrored-storage-keys'
import {
  isPageStorageKeyForRoute,
  isReadOnlyPageStorageKey,
  pageStorageEntriesForInit,
  pageStorageKeysForRoute,
  type PageStorageForInit
} from '../page-storage/page-storage-keys'

export type AppPageStorage = {
  /** False until the stored values are in memory; a page opened sooner would prime from defaults. */
  readonly ready: boolean
  readonly read: () => PageStorageForInit
  /** Reads what is stored again, for choices made on another screen. */
  readonly refresh: () => Promise<unknown>
  readonly write: (key: string, value: string | null) => void
}

export function useAppPageStorage(pathname: string): AppPageStorage {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let stale = false
    const keys = pageStorageKeysForRoute('', pathname)
    const release = retainMirroredStorage(keys)
    // A failed read leaves defaults, as it does on the app's own Home.
    void hydrateMirroredStorage(keys).then(() => {
      if (!stale) {
        setReady(true)
      }
    })
    return () => {
      stale = true
      release()
    }
  }, [pathname])
  return useMemo(
    () => ({
      ready,
      refresh: () => hydrateMirroredStorage(pageStorageKeysForRoute('', pathname)),
      read: () => {
        const { entries, oversize } = pageStorageEntriesForInit(
          readMirroredStorage(pageStorageKeysForRoute('', pathname))
        )
        return { storage: entries, storageOversize: oversize }
      },
      write: (key, value) => {
        if (!isReadOnlyPageStorageKey(key) && isPageStorageKeyForRoute(key, '', pathname)) {
          writeMirroredStorage(key, value)
        }
      }
    }),
    [pathname, ready]
  )
}
