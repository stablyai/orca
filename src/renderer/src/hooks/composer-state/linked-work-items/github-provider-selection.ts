import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { resolveGitHubWorkItemIdentity } from '#shared/new-workspace/github-work-item-identity'
import {
  buildGitHubWorkspaceSource as toGitHubLinkedWorkItem,
  shouldApplyWorkspaceSourceAutoName
} from '#shared/new-workspace/workspace-source'
import { getLinkedItemDisplayName } from '@/lib/workspace/creation/folder/folder-workspace-source-selection'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveGitHubPrStartPointForRepo } from '@/lib/source-control/review/github-pr-start-point'
import { getForkPushWarning } from '#shared/new-workspace/fork-push-warning'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { SmartGitHubPrStartPointSelection } from './source-selection-decisions'
import type { SmartWorkspaceNameFieldProps } from '@/lib/workspace/creation/smart-workspace-name-field-model'

export function useGitHubProviderSelection(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'githubSourceApplication'
    | 'branchStartPointActions'
  >
) {
  const { eligibleRepos } = groups.composerTargetStore
  const { isProjectGroupTarget, selectedRepo } = groups.runtimeTargetSelection
  const {
    linkedWorkItem,
    name,
    selectedRepoGitHubSourceContext,
    setLinkedTaskSourceContext,
    setLinkedWorkItem,
    setName
  } = groups.sourceContextState
  const {
    baseBranchNamesWorkspace,
    setBaseBranch,
    setBranchNameOverride,
    setBranchNameOverridePreservesNameEdits,
    setCompareBaseRef,
    setForkPushWarning,
    setLinkedGitLabIssue,
    setLinkedGitLabMR,
    setLinkedIssue,
    setLinkedPR,
    setPushTarget,
    setStartFromResetHint
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, lastAutoNameRef, smartSourceSelectionRef } = groups.asyncComposerState
  const { applyLinkedWorkItem } = groups.githubSourceApplication
  const { handleBaseBranchPrSelect } = groups.branchStartPointActions

  const handleSmartGitHubItemSelect = useCallback<
    SmartWorkspaceNameFieldProps['onGitHubItemSelect']
  >(
    (item, switchedTarget) => {
      smartSourceSelectionRef.current = null
      const identity = resolveGitHubWorkItemIdentity(item)
      const normalizedItem: GitHubWorkItem = {
        ...item,
        type: identity.type,
        number: identity.number
      }
      if (isProjectGroupTarget) {
        const linkedItem = toGitHubLinkedWorkItem(normalizedItem)
        setLinkedIssue(identity.type === 'issue' ? String(identity.number) : '')
        setLinkedPR(identity.type === 'pr' ? identity.number : null)
        setLinkedGitLabIssue(null)
        setLinkedGitLabMR(null)
        setLinkedWorkItem(linkedItem)
        setLinkedTaskSourceContext(selectedRepoGitHubSourceContext)
        const nextName = getLinkedItemDisplayName(linkedItem)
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
        return
      }
      setStartFromResetHint(null)
      setBranchNameOverride(undefined)
      setBranchNameOverridePreservesNameEdits(false)
      setForkPushWarning(null)
      branchAutoNameRef.current = ''
      // Resolve checkout refs against the run repo while preserving provider metadata from its possibly different source host.
      const runRepo =
        switchedTarget?.repo ??
        selectedRepo ??
        eligibleRepos.find((repo) => repo.id === item.repoId)
      applyLinkedWorkItem(normalizedItem, switchedTarget?.sourceContext)
      if (identity.type !== 'pr' || !runRepo) {
        if (identity.type === 'pr' || baseBranchNamesWorkspace) {
          setBaseBranch(undefined)
        }
        setCompareBaseRef(undefined)
        setPushTarget(undefined)
        return
      }
      setBaseBranch(undefined)
      setCompareBaseRef(undefined)
      setPushTarget(undefined)
      const startPointSelection: SmartGitHubPrStartPointSelection = {
        kind: 'github-pr',
        repoId: runRepo.id,
        item: normalizedItem
      }
      smartSourceSelectionRef.current = startPointSelection
      const resolvePrBase = resolveGitHubPrStartPointForRepo({
        repoId: runRepo.id,
        prNumber: identity.number,
        target: ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(runRepo)),
        ...(normalizedItem.branchName ? { headRefName: normalizedItem.branchName } : {}),
        ...(normalizedItem.baseRefName ? { baseRefName: normalizedItem.baseRefName } : {}),
        ...(normalizedItem.isCrossRepository !== undefined
          ? { isCrossRepository: normalizedItem.isCrossRepository }
          : {}),
        state: normalizedItem.state,
        headSha: normalizedItem.headSha
      })
      startPointSelection.pending = resolvePrBase
      void resolvePrBase
        .then((result) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          startPointSelection.resolved = result
          handleBaseBranchPrSelect(
            result.baseBranch,
            normalizedItem,
            result.pushTarget,
            result.branchNameOverride,
            result.compareBaseRef
          )
          // Fork pushes require maintainer edits; warn before GitHub rejects them.
          setForkPushWarning(getForkPushWarning(result))
        })
        .catch((error: unknown) => {
          if (smartSourceSelectionRef.current !== startPointSelection) {
            return
          }
          startPointSelection.pending = undefined
          setBaseBranch(undefined)
          setCompareBaseRef(undefined)
          setPushTarget(undefined)
          toast.error(
            readIpcErrorDetail(error) ??
              translate('auto.hooks.useComposerState.b2ead86962', 'Failed to resolve PR base.')
          )
        })
    },
    [
      applyLinkedWorkItem,
      baseBranchNamesWorkspace,
      eligibleRepos,
      handleBaseBranchPrSelect,
      isProjectGroupTarget,
      name,
      linkedWorkItem,
      selectedRepo,
      selectedRepoGitHubSourceContext,
      branchAutoNameRef,
      lastAutoNameRef,
      setBaseBranch,
      setBranchNameOverride,
      setBranchNameOverridePreservesNameEdits,
      setCompareBaseRef,
      setForkPushWarning,
      setLinkedGitLabIssue,
      setLinkedGitLabMR,
      setLinkedIssue,
      setLinkedPR,
      setLinkedTaskSourceContext,
      setLinkedWorkItem,
      setName,
      setPushTarget,
      setStartFromResetHint,
      smartSourceSelectionRef
    ]
  )

  return {
    handleSmartGitHubItemSelect
  }
}
