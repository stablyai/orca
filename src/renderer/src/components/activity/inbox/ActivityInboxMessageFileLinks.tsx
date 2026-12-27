// File paths in a message open the way chat's do: underlined once they exist on the workspace's computer,
// and a click opens them in Orca from the folder its agent runs in.
import { useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  FILE_LINK_CONTEXT_INPUT_KEYS,
  type NativeChatFileLinkContext
} from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { NativeChatFileLinkExistenceContext } from '@/components/native-chat/links/actions/native-chat-file-link-existence'
import { NativeChatLinkClickContext } from '@/components/native-chat/links/actions/native-chat-link-click-context'
import { useNativeChatFileLinkClick } from '@/components/native-chat/links/actions/use-native-chat-file-link-click'
import { useNativeChatTabFileLinkExistence } from '@/components/native-chat/links/actions/use-native-chat-file-link-existence'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectoryResolution
} from '@/components/native-chat/pane/routing/native-chat-tab-directory'
import { nativeChatPathBase } from '#shared/native-chat/file-access/native-chat-path-base'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export function ActivityInboxMessageFileLinks({
  worktreeId,
  hostId,
  tabId,
  children
}: {
  worktreeId: string | null
  /** The computer the workspace is on; paths stay plain while unknown. */
  hostId: ExecutionHostId | null
  /** The writer's tab while open: a chat adopted from a sub-folder resolves paths there. */
  tabId: string | undefined
  children: React.ReactNode
}): React.JSX.Element {
  const folders = useAppStoreFields(
    [
      'unifiedTabsByWorktree',
      'structuredSessionLaunchDirectoryByTabId',
      ...FILE_LINK_CONTEXT_INPUT_KEYS
    ],
    useShallow((s) => {
      if (!worktreeId || !hostId) {
        return null
      }
      const directory = resolveNativeChatTabDirectoryResolution(s, tabId ?? '', worktreeId, hostId)
      return directory.status === 'resolved'
        ? {
            worktreePath: directory.directory,
            taskFolderRoot: directory.taskFolderRoot,
            sessionFolder: resolveNativeChatSessionFolder(s, tabId ?? '', worktreeId)
          }
        : null
    })
  )
  const context = useMemo<NativeChatFileLinkContext | null>(() => {
    if (!worktreeId || !hostId || !folders) {
      return null
    }
    const pathBase = nativeChatPathBase(
      folders.worktreePath,
      folders.sessionFolder,
      folders.taskFolderRoot
    )
    return {
      worktreeId,
      worktreePath: folders.worktreePath,
      // Written on this computer, so never through a paired server.
      runtimeEnvironmentId: null,
      hostId,
      ...(tabId ? { sourceTabId: tabId } : {}),
      ...(pathBase ? { pathBase } : {})
    }
  }, [folders, hostId, tabId, worktreeId])
  const existence = useNativeChatTabFileLinkExistence(context)
  const onLinkClick = useNativeChatFileLinkClick(context)
  return (
    <NativeChatFileLinkExistenceContext value={existence}>
      <NativeChatLinkClickContext value={onLinkClick}>{children}</NativeChatLinkClickContext>
    </NativeChatFileLinkExistenceContext>
  )
}
