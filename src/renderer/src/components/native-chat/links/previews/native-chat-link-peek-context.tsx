import { createContext, useMemo, type ReactNode } from 'react'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveOwnerOrLocal } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useNativeChatGitHubRepo, type NativeChatGitHubRepo } from './native-chat-github-repo'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  authorityKey,
  type HostAuthorityKey
} from '../../../../../../shared/execution-host/host-authority'

export type NativeChatLinkPeek = {
  githubRepo: NativeChatGitHubRepo | null
  /** The chat's host, where GitHub links off `githubRepo`'s hosts find a repo to answer them; null
   *  leaves those links to the web preview. */
  githubRoutingAuthorityKey: HostAuthorityKey | null
  /** A folder chat, such as a bot's, has no repo for a bare `#12`; `owner/repo#12` still names one. */
  linkQualifiedGitHubReferences?: boolean
  /** Null while web link previews are turned off. */
  webPreviews: { runtimeEnvironmentId: string | null } | null
}

export const NativeChatLinkPeekContext = createContext<NativeChatLinkPeek>({
  githubRepo: null,
  githubRoutingAuthorityKey: null,
  webPreviews: null
})

/** Shared by a chat transcript or a single terminal URL. */
export function NativeChatLinkPeekProvider({
  fileLinkContext,
  hostId,
  isVisible = true,
  children
}: {
  fileLinkContext: { worktreeId?: string; runtimeEnvironmentId: string | null } | null
  /** The workspace's host when the caller knows it, as a bot's folder does: a same-id twin the
   *  active selection names on another host must not answer its GitHub links. */
  hostId?: ExecutionHostId
  isVisible?: boolean
  children: ReactNode
}): React.JSX.Element {
  const githubRepo = useNativeChatGitHubRepo(fileLinkContext?.worktreeId, isVisible, hostId)
  const isFolderChat = parseWorkspaceKey(fileLinkContext?.worktreeId ?? '')?.type === 'folder'
  const webPreviewsEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatLinkPreviews !== false
  )
  const runtimeEnvironmentId = fileLinkContext?.runtimeEnvironmentId ?? null
  const githubRoutingAuthorityKey = useAppStoreFields(workspaceOwnerKeys, (state) => {
    const match = fileLinkContext?.worktreeId
      ? resolveOwnerOrLocal(state, { workspaceId: fileLinkContext.worktreeId, hostId })
      : null
    return match?.kind === 'resolved' ? authorityKey(match.owner) : null
  })
  const value = useMemo(
    () => ({
      githubRepo,
      githubRoutingAuthorityKey,
      linkQualifiedGitHubReferences: isFolderChat,
      webPreviews: webPreviewsEnabled ? { runtimeEnvironmentId } : null
    }),
    [githubRepo, githubRoutingAuthorityKey, isFolderChat, runtimeEnvironmentId, webPreviewsEnabled]
  )
  return (
    <NativeChatLinkPeekContext.Provider value={value}>
      {children}
    </NativeChatLinkPeekContext.Provider>
  )
}
