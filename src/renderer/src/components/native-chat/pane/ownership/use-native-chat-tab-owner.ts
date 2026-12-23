import { useContext, useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { NativeChatViewTabContext } from './native-chat-view-memory'
import { createNativeChatTabOwnerSelector } from './native-chat-tab-owner'

/** Owning workspace of a chat tab; launch identity must not wait on its directory resolving. */
export function useNativeChatTabOwnerWorktreeId(tabId: string): string | null {
  const selectOwner = useMemo(() => createNativeChatTabOwnerSelector(tabId), [tabId])
  const selected = useAppStoreFields(['tabsByWorktree', 'unifiedTabsByWorktree'], selectOwner)
  const viewTab = useContext(NativeChatViewTabContext)
  return viewTab?.tabId === tabId ? viewTab.worktreeId : selected
}
