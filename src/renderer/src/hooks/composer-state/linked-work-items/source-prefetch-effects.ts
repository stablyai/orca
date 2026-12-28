import type { ComposerGroups } from '../composer-groups'
import { canUseRepoBackedComposerSources } from '@/lib/workspace/creation/new-workspace-ssh-gate'
import { useEffect } from 'react'
import { PER_REPO_FETCH_LIMIT } from '../../../../../shared/work-items/work-item-pagination'
import { getDefaultSetupDecision } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'

export function useSourcePrefetchEffects(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'derivedComposerState'
  >
) {
  const { prefetchWorkItems, prefetchWorktreeCreateBase, sshConnectedGeneration } =
    groups.composerTargetStore
  const {
    repoId,
    selectedRepo,
    selectedRepoConnectionId,
    selectedRepoIsGit,
    selectedRepoSshStatus
  } = groups.runtimeTargetSelection
  const { baseBranch, parentBranchPrefill } = groups.workspaceIdentityState
  const { keptSetupChoice, setSetupDecision } = groups.asyncComposerState
  const { setupConfig, setupPolicy, shouldWaitForSetupCheck } = groups.derivedComposerState

  // Warm PR cache before Start-from opens to avoid its initial loading frame.
  const canPrefetchSelectedRepoWorkItems =
    groups.composerTargetStore.preparingWorkspace &&
    canUseRepoBackedComposerSources({
      connectionId: selectedRepoConnectionId,
      status: selectedRepoSshStatus
    })

  const prefetchSshConnectedGeneration =
    selectedRepoConnectionId && selectedRepoSshStatus === 'connected' ? sshConnectedGeneration : 0

  // Each prefetched base takes its own prepared checkout.
  const baseIsUndecided = parentBranchPrefill === 'undecided'

  useEffect(() => {
    if (!repoId || !selectedRepoIsGit || !canPrefetchSelectedRepoWorkItems || baseIsUndecided) {
      return
    }
    void prefetchWorktreeCreateBase(repoId, baseBranch)
  }, [
    baseBranch,
    baseIsUndecided,
    canPrefetchSelectedRepoWorkItems,
    prefetchSshConnectedGeneration,
    prefetchWorktreeCreateBase,
    repoId,
    selectedRepoIsGit
  ])

  useEffect(() => {
    if (!selectedRepoIsGit || !selectedRepo?.path || !canPrefetchSelectedRepoWorkItems) {
      return
    }
    prefetchWorkItems(selectedRepo.id, selectedRepo.path, PER_REPO_FETCH_LIMIT, 'is:pr is:open')
  }, [
    canPrefetchSelectedRepoWorkItems,
    prefetchSshConnectedGeneration,
    prefetchWorkItems,
    selectedRepo?.id,
    selectedRepo?.path,
    selectedRepoIsGit
  ])

  const keptDecision = keptSetupChoice?.repoId === repoId ? keptSetupChoice.decision : undefined
  useEffect(() => {
    setSetupDecision(
      keptDecision ??
        (shouldWaitForSetupCheck
          ? null
          : getDefaultSetupDecision(Boolean(setupConfig), setupPolicy))
    )
  }, [keptDecision, setupConfig, setupPolicy, shouldWaitForSetupCheck, setSetupDecision])
}
