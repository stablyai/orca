// File paths in an Inbox card open the way chat's do: underlined once they exist in the workspace,
// and a click opens them in Orca.
import { useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  createWorkspaceFileLinkContextSelector,
  FILE_LINK_CONTEXT_INPUT_KEYS
} from '../native-chat/links/actions/native-chat-file-link-context'
import { NativeChatFileLinkExistenceContext } from '../native-chat/links/actions/native-chat-file-link-existence'
import { NativeChatLinkClickContext } from '../native-chat/links/actions/native-chat-link-click-context'
import { useNativeChatFileLinkClick } from '../native-chat/links/actions/use-native-chat-file-link-click'
import { useNativeChatFileLinkExistenceFor } from '../native-chat/links/actions/use-native-chat-file-link-existence'

export function InboxFileLinks({
  workspaceId,
  children
}: {
  /** The workspace the card came from; paths stay plain without one. */
  workspaceId: string | null
  children: React.ReactNode
}): React.JSX.Element {
  // This Inbox reads this computer's runtime, so its files are this computer's even where a remote twin is active.
  // An empty id resolves no context.
  const id = workspaceId ?? ''
  const select = useMemo(
    () => createWorkspaceFileLinkContextSelector(id, LOCAL_EXECUTION_HOST_ID),
    [id]
  )
  const context = useAppStoreFields(FILE_LINK_CONTEXT_INPUT_KEYS, select)
  const existence = useNativeChatFileLinkExistenceFor(context)
  // No popover to show here, so a click opens the file as the link-click settings allow.
  const onLinkClick = useNativeChatFileLinkClick(context)
  if (!context) {
    // No workspace Orca knows: whatever an outer surface provides still applies.
    return <>{children}</>
  }
  return (
    <NativeChatFileLinkExistenceContext value={existence}>
      <NativeChatLinkClickContext value={onLinkClick}>{children}</NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext>
  )
}
