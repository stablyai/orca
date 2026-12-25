import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { getLinkedWorkItemWorkspaceName } from '../../../../../shared/workspace/naming/workspace-name'
import { shouldApplyWorkspaceSourceAutoName } from '../../../../../shared/new-workspace/workspace-source'
import { resolveComposerManualBranchNameChange } from '../../../../../shared/new-workspace/composer-branch-selection'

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
    (item: GitLabWorkItem, options: { preserveBranchNameOverride?: boolean } = {}): void => {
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
      setLinkedTaskSourceContext(null)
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
      if (!options.preserveBranchNameOverride) {
        setBranchNameOverride(undefined)
        setBranchNameOverridePreservesNameEdits(false)
        branchAutoNameRef.current = ''
      }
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
      const next = resolveComposerManualBranchNameChange({
        value,
        pushTarget,
        forkPushWarning
      })
      if (smartSourceSelectionRef.current?.kind === 'github-submit-lookup') {
        smartSourceSelectionRef.current = null
      } else if (smartSourceSelectionRef.current?.kind === 'gitlab-mr') {
        smartSourceSelectionRef.current.branchOverrideEdited = true
        smartSourceSelectionRef.current.editedBranchNameOverride = next.branchNameOverride
      }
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
