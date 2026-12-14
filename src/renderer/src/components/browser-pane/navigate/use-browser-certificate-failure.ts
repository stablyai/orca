import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useBrowserCertificateFailure(pageId: string) {
  return useAppStoreKey('browserCertificateFailuresByPageId', (byId) => byId[pageId] ?? null)
}
