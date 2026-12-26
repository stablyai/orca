import { useMemo } from 'react'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  createWorkspaceChatSplitSelector,
  useWorkspaceChatSplitStore,
  workspaceChatSplitFields
} from './workspace-chat-split'

export function useWorkspaceChatSplitEntries() {
  const split = useWorkspaceChatSplitStore((state) => state.split)
  const ownership = useWindowOwnershipSnapshot()
  const selectEntries = useMemo(
    () => createWorkspaceChatSplitSelector(split, ownership),
    [split, ownership]
  )
  const entries = useAppStoreFieldsWhen(!!split, workspaceChatSplitFields, selectEntries, null)
  return { split, entries }
}
