import { useAppStoreEntry } from '@/store/use-app-store-keys'

export function useBrowserCertificateFailure(pageId: string) {
  return useAppStoreEntry('browserCertificateFailuresByPageId', pageId, (entry) => entry ?? null)
}
