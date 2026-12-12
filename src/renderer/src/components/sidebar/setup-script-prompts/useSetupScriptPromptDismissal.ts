import { useAppStore } from '@/store/index'
import { selectEphemeralVmWorkspaceRuntime } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { isSetupScriptPromptDismissed } from '@/runtime/repo-hooks/setup-script-prompt'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type RepoHostTarget
} from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

type SetupScriptPromptDismissal = { dismissalRepoHostIdentity: string; isDismissed: boolean }

/**
 * Each recipe VM checkout is a new repo id on a new runtime host, so it is keyed by the recipe's
 * source repo, which is always local (recipes reject SSH and folder repos).
 */
export function resolveSetupScriptPromptDismissal(
  repo: RepoHostTarget,
  recipeSourceRepoId: string | undefined,
  dismissedEntries: readonly string[]
): SetupScriptPromptDismissal {
  const repoHostIdentity = getRepoHostIdentity(repo)
  if (!recipeSourceRepoId) {
    return {
      dismissalRepoHostIdentity: repoHostIdentity,
      isDismissed: isSetupScriptPromptDismissed(repoHostIdentity, dismissedEntries)
    }
  }
  const sourceHostIdentity = getRepoHostIdentityForParts(
    recipeSourceRepoId,
    LOCAL_EXECUTION_HOST_ID
  )
  return {
    dismissalRepoHostIdentity: sourceHostIdentity,
    isDismissed:
      isSetupScriptPromptDismissed(sourceHostIdentity, dismissedEntries) ||
      isSetupScriptPromptDismissed(repoHostIdentity, dismissedEntries)
  }
}

export function useSetupScriptPromptDismissal(input: {
  activeRepo: Repo | null
  activeWorktreeId: string | null
  activeWorktree: Pick<Worktree, 'repoId'> | null
}): SetupScriptPromptDismissal | null {
  const { activeRepo, activeWorktreeId, activeWorktree } = input
  const dismissedEntries = useAppStore((s) => s.setupScriptPromptDismissedRepoIds)
  const recipeSourceRepoId = useAppStore((state) =>
    activeWorktreeId && activeRepo && activeWorktree?.repoId === activeRepo.id
      ? selectEphemeralVmWorkspaceRuntime(state, activeWorktreeId)?.sourceRepoId
      : undefined
  )
  return activeRepo
    ? resolveSetupScriptPromptDismissal(activeRepo, recipeSourceRepoId, dismissedEntries)
    : null
}
