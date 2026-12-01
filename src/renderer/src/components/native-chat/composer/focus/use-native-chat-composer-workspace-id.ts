import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { createNativeChatTabOwnerSelector } from '../../pane/ownership/native-chat-tab-owner'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'

/** Workspace ownership for insertion targeting; structured transports carry it directly. */
export function useNativeChatComposerWorkspaceId(
  terminalTabId: string,
  structuredTransport: NativeChatStructuredComposerTransport | undefined
): string | null {
  const selectTabOwner = useMemo(
    () => createNativeChatTabOwnerSelector(terminalTabId),
    [terminalTabId]
  )
  const tabWorkspaceId = useAppStore(selectTabOwner)
  return structuredTransport?.worktreeId ?? tabWorkspaceId
}
