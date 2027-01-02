import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { resolveGitHubWorkItemIdentity } from '#shared/new-workspace/github-work-item-identity'
import { getLinkedWorkItemWorkspaceName } from '#shared/workspace/naming/workspace-name'
import { shouldApplyWorkspaceSourceAutoName } from '#shared/new-workspace/workspace-source'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'

export function useGitHubSourceApplication(
  groups: Pick<
    ComposerGroups,
    'sourceContextState' | 'workspaceIdentityState' | 'asyncComposerState'
  >
) {
  const {
    linkedWorkItem,
    name,
    selectedRepoGitHubSourceContext,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setName
  } = groups.sourceContextState
  const {
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef } = groups.asyncComposerState

  const applyLinkedWorkItem = useCallback(
    (
      item: GitHubWorkItem,
      sourceContext: TaskSourceContext | null = selectedRepoGitHubSourceContext
    ): void => {
      const identity = resolveGitHubWorkItemIdentity(item)
      const normalizedItem: GitHubWorkItem = {
        ...item,
        type: identity.type,
        number: identity.number
      }
      if (identity.type === 'issue') {
        setLinkedIssue(String(identity.number))
        setLinkedPR(null)
      } else {
        setLinkedIssue('')
        setLinkedPR(identity.number)
      }
      setLinkedGitLabIssue(null)
      setLinkedGitLabMR(null)
      setLinkedWorkItem({
        type: identity.type,
        provider: 'github',
        number: identity.number,
        title: item.title,
        url: item.url,
        ...(item.repoId ? { repoId: item.repoId } : {})
      })
      setLinkedTaskSourceContext(sourceContext)
      const suggestedName = getLinkedWorkItemWorkspaceName(normalizedItem).seedName
      // Lookup URLs/#numbers are not chosen names; replace them with title-derived names rather than URL slugs.
      if (
        suggestedName &&
        shouldApplyWorkspaceSourceAutoName({
          currentName: name,
          lastAutoName: lastAutoNameRef.current,
          lookupTextIsQuery: !linkedWorkItem
        })
      ) {
        setName(suggestedName)
        lastAutoNameRef.current = suggestedName
      }
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      branchAutoNameRef.current = ''
    },
    [
      name,
      linkedWorkItem,
      selectedRepoGitHubSourceContext,
      branchAutoNameRef,
      lastAutoNameRef,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName
    ]
  )

  return {
    applyLinkedWorkItem
  }
}
