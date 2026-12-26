import type { ReactNode } from 'react'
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
import {
  ProjectGitHubReposContext,
  useProjectGitHubRepos
} from './links/previews/native-chat-project-github-repos'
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
  const projectRepos = useProjectGitHubRepos(
    value.image.isVisible,
    value.image.fileLinkContext?.worktreeId
  )
  return (
    <NativeChatVisualOwnerContext.Provider value={value.visualOwner}>
      <NativeChatFileLinkExistenceContext.Provider value={value.existence}>
        <NativeChatMarkdownImageOwnerContext.Provider value={value.image}>
          <NativeChatLinkPeekProvider
            fileLinkContext={value.image.fileLinkContext}
            isVisible={value.image.isVisible}
          >
            <ProjectGitHubReposContext.Provider value={projectRepos}>
              {children}
            </ProjectGitHubReposContext.Provider>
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
  return (
    <NativeChatTranscriptScope value={{ visualOwner, image, existence }}>
      {children}
    </NativeChatTranscriptScope>
  )
}
