import { useMemo, type ReactNode } from 'react'
import { NativeChatCommandSourceContext } from './markdown/code/native-chat-command-source'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  NativeChatVisualOwnerContext,
  useNativeChatTabVisualOwner
} from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  NativeChatMarkdownImageOwnerContext,
  useNativeChatTabMarkdownImageOwner,
  type NativeChatMarkdownImageOwner
} from './media/images/native-chat-markdown-image-owner'
import { NativeChatLinkPeekProvider } from './links/previews/native-chat-link-peek-context'
import { NativeChatFileLinkExistenceContext } from './links/actions/native-chat-file-link-existence'
import type { NativeChatFileLinkExistence } from '../../../../shared/native-chat/file-access/native-chat-file-link-existence'
import { useNativeChatTabFileLinkExistence } from './links/actions/use-native-chat-file-link-existence'

export type NativeChatTranscriptScopeValue = {
  visualOwner: NativeChatVisualOwner | null
  image: NativeChatMarkdownImageOwner
  existence: NativeChatFileLinkExistence | null
}

/** Every context a transcript's rows read. Tab chats and bot group rooms both mount this one set. */
export function NativeChatTranscriptScope({
  value,
  children
}: {
  value: NativeChatTranscriptScopeValue
  children: ReactNode
}): React.JSX.Element {
  return (
    <NativeChatVisualOwnerContext.Provider value={value.visualOwner}>
      <NativeChatFileLinkExistenceContext.Provider value={value.existence}>
        <NativeChatMarkdownImageOwnerContext.Provider value={value.image}>
          <NativeChatLinkPeekProvider
            fileLinkContext={value.image.fileLinkContext}
            isVisible={value.image.isVisible}
          >
            {children}
          </NativeChatLinkPeekProvider>
        </NativeChatMarkdownImageOwnerContext.Provider>
      </NativeChatFileLinkExistenceContext.Provider>
    </NativeChatVisualOwnerContext.Provider>
  )
}

/** A tab's chat: everything resolves from the tab's workspace. Bridge chats have no visual owner. */
export function NativeChatTabTranscriptScope({
  tabId,
  isVisible,
  sessionId,
  target,
  children
}: {
  tabId: string
  isVisible: boolean
  sessionId: string | null
  target?: RuntimeClientTarget
  children: ReactNode
}): React.JSX.Element {
  const visualOwner = useNativeChatTabVisualOwner(target ?? null, sessionId, tabId)
  const image = useNativeChatTabMarkdownImageOwner(tabId, isVisible, sessionId)
  const existence = useNativeChatTabFileLinkExistence(
    image.wslMovedFileLinkContext ?? image.fileLinkContext,
    isVisible
  )
  const host = image.runtimeContext
  const worktreeId = host?.worktreeId
  const cwd = image.fileLinkContext?.pathBase ?? host?.worktreePath
  const environmentId = host ? runtimeTargetEnvironmentId(host.target) : null
  const hostMatches = !target || runtimeTargetEnvironmentId(target) === environmentId
  const commandSource = useMemo(
    () =>
      isVisible && worktreeId && cwd && hostMatches
        ? { tabId, worktreeId, cwd, environmentId }
        : null,
    [isVisible, tabId, worktreeId, cwd, environmentId, hostMatches]
  )
  return (
    <NativeChatTranscriptScope value={{ visualOwner, image, existence }}>
      <NativeChatCommandSourceContext.Provider value={commandSource}>
        {children}
      </NativeChatCommandSourceContext.Provider>
    </NativeChatTranscriptScope>
  )
}
