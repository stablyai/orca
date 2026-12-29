import { useShallow } from '@/store/shallow'
import type { ComposerGroups } from './composer-groups'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { createWorktreePathsSelector } from '@/store/workspaces/catalog/worktree-list-projections'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useMemo, useState } from 'react'
import {
  parseGitHubIssueOrPRNumber,
  parseGitHubIssueOrPRLink
} from '../../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import { useRetiredWorktreeNames } from '@/hooks/composer-state/workspace-identity/useRetiredWorktreeNames'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'

const NO_PATHS: Record<string, readonly string[]> = {}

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
  const [selectPaths] = useState(createWorktreePathsSelector)
  const usedPaths = useAppStoreFieldsWhen(
    groups.composerTargetStore.preparingWorkspace,
    ['worktreesByRepo'],
    useShallow((state) => selectPaths(selectWorktreesByRepo(state))),
    NO_PATHS
  )
  const retiredWorktreeNames = useRetiredWorktreeNames(
    groups.composerTargetStore.preparingWorkspace ? repoId : null,
    usedPaths[repoId]
  )
  const fallbackCreatureName = useMemo(
    () =>
      getSuggestedCreatureName(
        {
          used: Object.values(usedPaths).flatMap((paths) => paths.map((path) => ({ path })))
        },
        undefined,
        retiredWorktreeNames
      ),
    [usedPaths, retiredWorktreeNames]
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
