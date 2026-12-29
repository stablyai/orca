import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { mountedGitLabIssueIdentity } from '#shared/work-items/task-repository-scope'
import { getTaskRepoProjectKey } from '#shared/work-items/task-repo-selection'
import { buildTaskSourceContextFromRepo } from '#shared/work-items/task-source-context'
import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { shouldApplyWorkspaceSourceAutoName } from '../../../../../shared/new-workspace/workspace-source'
import { resolveComposerManualBranchNameChange } from '../../../../../shared/new-workspace/composer-branch-selection'

function getMountedGitLabIssueContext(repo: Repo | undefined, item: GitLabWorkItem) {
  if (
    !repo ||
    repo.id !== item.repoId ||
    (item.repoHostId && item.repoHostId !== getRepoExecutionHostId(repo))
  ) {
    return null
  }
  const providerIdentity = mountedGitLabIssueIdentity(repo, item)
  return (
    providerIdentity &&
    buildTaskSourceContextFromRepo({
      provider: 'gitlab',
      repo,
      projectId: getTaskRepoProjectKey(repo),
      projectHostSetupId: repo.id,
      providerIdentity
    })
  )
}

export function useSourceIdentityActions(
  groups: Pick<
    ComposerGroups,
    'sourceContextState' | 'workspaceIdentityState' | 'asyncComposerState'
  >
) {
  const { linkedWorkItem, name, setLinkedTaskSourceContext, setLinkedWorkItem, setName } =
    groups.sourceContextState
  const {
    branchIntent,
    branchNameOverride,
    branchNameOverridePreservesNameEdits,
    forkPushWarning,
    pushTarget,
    setBranchNameOverride,
    setBranchIntent,
    setBranchNameOverridePreservesNameEdits,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setPushTarget,
    setReuseSelectedBranch
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef, setCreateError, smartSourceSelectionRef } =
    groups.asyncComposerState

  // Clear the other provider’s hidden slots so stale identity cannot win review routing.
  const applyLinkedGitLabWorkItem = useCallback(
    (item: GitLabWorkItem, repo?: Repo): void => {
      smartSourceSelectionRef.current = null
      if (item.type === 'issue') {
        setLinkedGitLabIssue(item.number)
        setLinkedGitLabMR(null)
      } else {
        setLinkedGitLabIssue(null)
        setLinkedGitLabMR(item.number)
      }
      setLinkedIssue('')
      setLinkedPR(null)
      setLinkedTaskSourceContext(getMountedGitLabIssueContext(repo, item))
      setLinkedWorkItem({
        type: item.type,
        provider: 'gitlab',
        number: item.number,
        title: item.title,
        url: item.url
      })
      const nextName = getLinkedWorkItemWorkspaceName({
        type: item.type,
        provider: 'gitlab',
        number: item.number,
        title: item.title
      }).seedName
      if (
        nextName &&
        shouldApplyWorkspaceSourceAutoName({
          currentName: name,
          lastAutoName: lastAutoNameRef.current,
          lookupTextIsQuery: !linkedWorkItem
        })
      ) {
        setName(nextName)
        lastAutoNameRef.current = nextName
      }
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      branchAutoNameRef.current = ''
    },
    [
      name,
      linkedWorkItem,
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
      setName,
      smartSourceSelectionRef
    ]
  )

  const handleNameValueChange = useCallback(
    (nextName: string): void => {
      if (nextName !== name && smartSourceSelectionRef.current?.kind === 'github-submit-lookup') {
        smartSourceSelectionRef.current = null
      }
      // Manual edits stop source-driven renaming until cleared.
      if (!nextName.trim()) {
        lastAutoNameRef.current = ''
      } else if (name !== lastAutoNameRef.current) {
        lastAutoNameRef.current = ''
      }
      if (
        branchNameOverride &&
        !branchNameOverridePreservesNameEdits &&
        nextName !== branchAutoNameRef.current
      ) {
        setBranchNameOverride(undefined)
        branchAutoNameRef.current = ''
      }
      setName(nextName)
      setCreateError(null)
    },
    [
      branchNameOverride,
      branchNameOverridePreservesNameEdits,
      name,
      branchAutoNameRef,
      lastAutoNameRef,
      setBranchNameOverride,
      setCreateError,
      setName,
      smartSourceSelectionRef
    ]
  )

  const handleBranchNameOverrideChange = useCallback(
    (value: string | undefined): void => {
      if (smartSourceSelectionRef.current?.kind === 'github-submit-lookup') {
        smartSourceSelectionRef.current = null
      }
      const next = resolveComposerManualBranchNameChange({
        value,
        pushTarget,
        forkPushWarning
      })
      setBranchNameOverride(next.branchNameOverride)
      if (branchIntent === 'create-new') {
        setBranchIntent('create-new')
      }
      setBranchNameOverridePreservesNameEdits(Boolean(next.branchNameOverride))
      setPushTarget(next.pushTarget)
      setForkPushWarning(next.forkPushWarning)
      setReuseSelectedBranch(false)
      branchAutoNameRef.current = ''
    },
    [
      forkPushWarning,
      pushTarget,
      branchAutoNameRef,
      branchIntent,
      setBranchNameOverride,
      setBranchIntent,
      setBranchNameOverridePreservesNameEdits,
      setForkPushWarning,
      setPushTarget,
      setReuseSelectedBranch,
      smartSourceSelectionRef
    ]
  )

  return {
    applyLinkedGitLabWorkItem,
    handleNameValueChange,
    handleBranchNameOverrideChange
  }
}
