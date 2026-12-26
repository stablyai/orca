import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { useTranslate } from '@/i18n/use-translate'
import { findGithubPrWorkspaceAttachment } from '@/lib/work-items/github/github-work-item-workspace-attachment'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { workspaceNavigationRequested } from '@/lib/workspace/activation/worktree-activation-outcome'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { normalizeGitRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import { getWorkspaceAttachments } from '#shared/workspace-attachments/workspace-attachments'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import { NEW_WORKSPACE } from './ComposerPrWorkspaceChoice'

/** Offers the workspaces that already hold the PR picked in this composer. */
export function useComposerPrWorkspaces(card: ComposerCardProps, onOpened: () => void) {
  const t = useTranslate()
  const { repoId, selectedRepoExecutionHostId: hostId, linkedWorkItem: pr } = card
  const { onSmartGitHubItemSelect } = card
  // A PR the composer opened with is there to create from, so only a pick made here counts.
  const [picked, setPicked] = useState<{ url: string; choice?: string; target?: string }>()
  const pick = useCallback(
    (item: GitHubWorkItem): void => {
      setPicked({ url: item.url })
      onSmartGitHubItemSelect(item)
    },
    [onSmartGitHubItemSelect]
  )
  const offered =
    hostId &&
    pr?.type === 'pr' &&
    pr.url === picked?.url &&
    card.branchesEnabled &&
    !card.selectedEphemeralVmRecipeId
  const worktrees = useAppStoreEntry('worktreesByRepo', offered ? repoId : null)
  // A link saved with only a number is the project's own PR, never one from another repository.
  const isProjectPr =
    normalizeGitRemoteUrl(pr?.url.split('/pull/')[0] ?? '') ===
    card.selectedRepo?.gitRemoteIdentity?.canonicalKey
  const workspaces =
    offered && worktrees
      ? worktrees.filter(
          (worktree) =>
            worktreeOwnerMatchesHost(worktree, hostId) &&
            !isWorktreeRetiredByRemoval(worktree) &&
            findGithubPrWorkspaceAttachment([worktree], repoId, pr.number, pr.url) &&
            (isProjectPr || getWorkspaceAttachments(worktree).some(({ url }) => url === pr.url))
        )
      : []
  if (!offered || workspaces.length === 0) {
    return { pick }
  }
  // Changing Run on keeps the PR, so a choice counts only on the host it was made for.
  const target = getRepoHostIdentityForParts(repoId, hostId)
  const chosen = picked.target === target ? picked.choice : undefined
  const selected =
    chosen === NEW_WORKSPACE
      ? undefined
      : (workspaces.find(({ id }) => id === chosen) ?? workspaces[0])
  const open = (workspaceId: string): void => {
    const outcome = activateAndRevealWorktreeWithOutcome(workspaceId, {
      executionHostId: hostId,
      navigationIntent: 'user-open'
    })
    if (workspaceNavigationRequested(outcome)) {
      onOpened()
      return
    }
    toast.error(
      t(
        'auto.components.TaskPage.534a9c6017',
        'Unable to open the workspace attached to this pull request.'
      )
    )
  }
  return {
    pick,
    choice: {
      workspaces,
      selected,
      onSelect: (choice: string) => setPicked({ url: pr.url, choice, target })
    },
    open: selected && (() => open(selected.id))
  }
}
