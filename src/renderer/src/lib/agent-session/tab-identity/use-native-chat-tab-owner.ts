import { useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { createNativeChatTabOwnerSelector } from './native-chat-tab-owner'

/** Owning workspace of a chat tab; launch identity must not wait on its directory resolving. */
export function useNativeChatTabOwnerWorktreeId(tabId: string): string | null {
  const selectOwner = useMemo(() => createNativeChatTabOwnerSelector(tabId), [tabId])
  return useAppStoreFields(['tabsByWorktree', 'unifiedTabsByWorktree'], selectOwner)
}
