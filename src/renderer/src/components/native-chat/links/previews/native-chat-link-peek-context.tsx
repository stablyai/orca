import { createContext, useMemo, type ReactNode } from 'react'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveOwnerOrLocal } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useNativeChatGitHubRepo, type NativeChatGitHubRepo } from './native-chat-github-repo'
import { nativeChatLinksBareGitHubReferences } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  type HostAuthorityKey
} from '../../../../../../shared/execution-host/host-authority'

export type NativeChatLinkPeek = {
  githubRepo: NativeChatGitHubRepo | null
  /** The chat's host, where GitHub links off `githubRepo`'s hosts find a repo to answer them; null
   *  leaves those links to the web preview. */
  githubRoutingAuthorityKey: HostAuthorityKey | null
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
  const webPreviewsEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatLinkPreviews !== false
  )
  const linksBareReferences = useAppStoreKey(
    'settings',
    (settings) =>
      nativeChatLinksBareGitHubReferences(settings) &&
      !(
        githubRepo &&
        settings?.nativeChatBareReferenceExclusions?.includes(getRepoHostIdentity(githubRepo.repo))
      )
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
      // With a reference repo the host is github.com, so `owner/repo#123` stays linked without it.
      githubRepo:
        !linksBareReferences && githubRepo?.referenceRepo
          ? { ...githubRepo, referenceRepo: null, linkQualifiedGitHubReferences: true }
          : githubRepo,
      githubRoutingAuthorityKey,
      webPreviews: webPreviewsEnabled ? { runtimeEnvironmentId } : null
    }),
    [
      githubRepo,
      githubRoutingAuthorityKey,
      linksBareReferences,
      runtimeEnvironmentId,
      webPreviewsEnabled
    ]
  )
  return (
    <NativeChatLinkPeekContext.Provider value={value}>
      {children}
    </NativeChatLinkPeekContext.Provider>
  )
}
