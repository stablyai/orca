import type { ComposerGroups } from './composer-groups'
import { useMemo } from 'react'
import {
  parseGitHubIssueOrPRNumber,
  parseGitHubIssueOrPRLink
} from '../../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import { useRetiredWorktreeNames } from '@/hooks/composer-state/workspace-identity/useRetiredWorktreeNames'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'

export function useDerivedComposerState(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'selectedRepoSlug'
  >
) {
  const { worktreesByRepo } = groups.composerTargetStore
  const { repoId } = groups.runtimeTargetSelection
  const { name } = groups.sourceContextState
  const { linkedGitLabMR, linkedIssue, linkedPR } = groups.workspaceIdentityState
  const { selectedRepoSlug } = groups

  const parsedLinkedIssueNumber = useMemo(
    () => (linkedIssue.trim() ? parseGitHubIssueOrPRNumber(linkedIssue) : null),
    [linkedIssue]
  )

  // Recover pasted PR numbers when no picker populated linkedPR.
  const effectiveLinkedPR = useMemo<number | null>(() => {
    if (linkedPR !== null) {
      return linkedPR
    }
    const fromName = parseGitHubIssueOrPRLink(name)
    // Require the resolved selected-repo slug to match, preventing links to a foreign same-numbered PR.
    if (
      fromName &&
      fromName.type === 'pr' &&
      selectedRepoSlug &&
      githubRepoIdentityKey(fromName.slug) === githubRepoIdentityKey(selectedRepoSlug)
    ) {
      return fromName.number
    }
    return null
  }, [linkedPR, name, selectedRepoSlug])

  // Blank unseeded names need globally unique creature names; exclude retired paths too.
  const retiredNamesRefreshKey = useMemo(
    () =>
      (worktreesByRepo[repoId] ?? [])
        .map((worktree) => worktree.path)
        .sort()
        .join('\0'),
    [repoId, worktreesByRepo]
  )

  const retiredWorktreeNames = useRetiredWorktreeNames(repoId, retiredNamesRefreshKey)

  const fallbackCreatureName = useMemo(
    () => getSuggestedCreatureName(worktreesByRepo, undefined, retiredWorktreeNames),
    [worktreesByRepo, retiredWorktreeNames]
  )

  const workspaceSeedName = useMemo(
    () =>
      getWorkspaceSeedName({
        explicitName: name,
        linkedIssueNumber: parsedLinkedIssueNumber,
        linkedPR,
        linkedGitLabMR,
        fallbackName: fallbackCreatureName
      }),
    [fallbackCreatureName, linkedGitLabMR, linkedPR, name, parsedLinkedIssueNumber]
  )

  return {
    parsedLinkedIssueNumber,
    effectiveLinkedPR,
    fallbackCreatureName,
    workspaceSeedName
  }
}
