import { useSyncExternalStore } from 'react'
import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import {
  onPageStorage,
  readPageStorage
} from '../../mobile-web-shell/bridge/page-storage/page-async-storage'
import { usePageBridgeClientIfPresent } from '../../transport/connection/client-context.web'

export function useShellStorage(): Readonly<Record<string, string>> | null {
  const client = usePageBridgeClientIfPresent()
  // Settings is a page that changes these itself, so it must see its own choice before the app repeats it.
  const own = readPageComputers() !== null
  return useSyncExternalStore(
    own ? onPageStorage : (client?.onStorageUpdate ?? (() => () => undefined)),
    () => (own ? readPageStorage() : (client?.getShellSession()?.storage ?? null))
  )
}
