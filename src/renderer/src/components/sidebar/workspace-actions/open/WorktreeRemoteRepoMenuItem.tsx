import React, { useEffect, useState } from 'react'
import { Gitlab } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { AzureDevOpsIcon } from '@/components/icons/AzureDevOpsIcon'
import { BitbucketIcon } from '@/components/icons/BitbucketIcon'
import { GiteaIcon } from '@/components/icons/GiteaIcon'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { WorktreeRowOpenInOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import type { RemoteRepoWebLink } from '../../../../../../shared/git/remotes/remote-repo-web-link'

const PROVIDERS: Record<
  RemoteRepoWebLink['provider'],
  { label: string; Icon: (props: { className?: string }) => React.ReactNode }
> = {
  github: { label: 'GitHub', Icon: GitHubIcon },
  gitlab: { label: 'GitLab', Icon: Gitlab },
  bitbucket: { label: 'Bitbucket', Icon: BitbucketIcon },
  gitea: { label: 'Gitea', Icon: GiteaIcon },
  'azure-devops': { label: 'Azure DevOps', Icon: AzureDevOpsIcon }
}

// Codeberg runs Forgejo and parses as Gitea, but goes by its own name.
function providerLabel({ url, provider }: RemoteRepoWebLink): string {
  return new URL(url).hostname === 'codeberg.org' ? 'Codeberg' : PROVIDERS[provider].label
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
    callRuntimeRpc<RemoteRepoWebLink | null>(
      runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      'git.remoteRepoLink',
      { worktree: toRuntimeWorktreeSelector(worktreeId) },
      // Read when the row menu opens, so it must not wake a sleeping host.
      { timeoutMs: 15_000, background: true, wake: false }
    )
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
  const { Icon } = PROVIDERS[shownLink.provider]
  return (
    <>
      <DropdownMenuItem
        onClick={(event) => event.stopPropagation()}
        onSelect={() => {
          openAppHttpLink(shownLink.url, { worktreeId })
        }}
        disabled={disabled}
      >
        <Icon className="size-3.5" />
        <span className="min-w-0 truncate">{providerLabel(shownLink)}</span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}
