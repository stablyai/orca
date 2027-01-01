import { useAppStoreEntry } from '@/store/use-app-store-keys'

/** The server profile its latest page snapshot reports; null until then (Default). */
export function useServerBrowserPageProfileId(browserPageId: string): string | null {
  return useAppStoreEntry(
    'remoteBrowserPageHandlesByPageId',
    browserPageId,
    (entry) => entry?.browserProfileId ?? null
  )
}
