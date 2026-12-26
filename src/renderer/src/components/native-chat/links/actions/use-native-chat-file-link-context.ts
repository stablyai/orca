import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  createNativeChatFileLinkContextSelector,
  FILE_LINK_CONTEXT_INPUT_KEYS
} from './native-chat-file-link-context'

export function useNativeChatFileLinkContext(terminalTabId: string) {
  const selectContext = useMemo(
    () => createNativeChatFileLinkContextSelector(terminalTabId),
    [terminalTabId]
  )
  return useAppStoreFields(
    [
      'tabsByWorktree',
      'unifiedTabsByWorktree',
      'structuredSessionLaunchDirectoryByTabId',
      ...FILE_LINK_CONTEXT_INPUT_KEYS
    ],
    useShallow(selectContext)
  )
}
