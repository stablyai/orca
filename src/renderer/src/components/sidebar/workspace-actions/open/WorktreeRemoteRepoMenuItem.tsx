import React, { useEffect, useState } from 'react'
import { ExternalLink, Gitlab } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeGitRemoteRepoLink } from '@/runtime/source-control/git/runtime-git-working-tree-client'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { WorktreeRowOpenInOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import type { RemoteRepoWebLink } from '../../../../../../shared/git/remotes/remote-repo-web-link'

const PROVIDER_LABELS: Record<RemoteRepoWebLink['provider'], string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket'
}

function ProviderIcon({
  provider
}: {
  provider: RemoteRepoWebLink['provider']
}): React.JSX.Element {
  if (provider === 'github') {
    return <GitHubIcon className="size-3.5" />
  }
  return provider === 'gitlab' ? (
    <Gitlab className="size-3.5" />
  ) : (
    <ExternalLink className="size-3.5" />
  )
}

/** The workspace's default remote as a forge web page; null for folders and unknown hosts. */
export function useWorktreeRemoteRepoLink(
  worktreeId: string,
  worktreePath: string,
  owner: WorktreeRowOpenInOwner,
  enabled: boolean
): RemoteRepoWebLink | null {
  const { runtimeEnvironmentId, connectionId, ownerUnresolved } = owner
  const lookupKey = [worktreeId, worktreePath, runtimeEnvironmentId, connectionId].join('\0')
  // Tagged with its lookup so a link fetched for a previous owner is never returned.
  const [result, setResult] = useState<{ key: string; link: RemoteRepoWebLink | null }>()

  useEffect(() => {
    if (!enabled || ownerUnresolved) {
      return
    }
    let cancelled = false
    getRuntimeGitRemoteRepoLink({
      target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      worktreeId,
      worktreePath,
      connectionId: connectionId ?? undefined
    })
      .then((next) => {
        if (!cancelled) {
          setResult({ key: lookupKey, link: next })
        }
      })
      .catch((error: unknown) => {
        console.debug('[open-in] repository link lookup failed', { worktreeId, error })
      })
    return () => {
      cancelled = true
    }
  }, [
    connectionId,
    enabled,
    lookupKey,
    ownerUnresolved,
    runtimeEnvironmentId,
    worktreeId,
    worktreePath
  ])

  return enabled && !ownerUnresolved && result?.key === lookupKey ? result.link : null
}

export function WorktreeRemoteRepoMenuItem({
  link,
  worktreeId,
  disabled
}: {
  link: RemoteRepoWebLink | null
  worktreeId: string
  disabled?: boolean
}): React.JSX.Element | null {
  // Frozen while the submenu is open so a late lookup never shifts rows under the pointer.
  const [shownLink] = useState(link)
  if (!shownLink) {
    return null
  }
  return (
    <>
      <DropdownMenuItem
        onClick={(event) => event.stopPropagation()}
        onSelect={() => {
          openAppHttpLink(shownLink.url, { worktreeId })
        }}
        disabled={disabled}
      >
        <ProviderIcon provider={shownLink.provider} />
        <span className="min-w-0 truncate">{PROVIDER_LABELS[shownLink.provider]}</span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}
