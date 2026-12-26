import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'

export function useMarkdownFrontmatterVisible(fileId: string | null): boolean {
  const override = useAppStoreEntry('markdownFrontmatterVisible', fileId || null)
  const showByDefault = useAppStoreKey(
    'settings',
    (settings) => settings?.markdownFrontmatterVisibleByDefault !== false
  )
  return override ?? showByDefault
}
