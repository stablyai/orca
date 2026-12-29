import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { EphemeralVmWorkspaceRuntime } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { isSetupScriptPromptDismissed } from '@/runtime/repo-hooks/setup-script-prompt'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts,
  type RepoHostTarget
} from '../../../../../shared/repository/repo-host-identity'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'

function findRecipeSourceRepoId(
  repo: RepoHostTarget,
  runtimes: Record<string, EphemeralVmWorkspaceRuntime>
): string | undefined {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return Object.values(runtimes).find(
    (runtime) =>
      runtime.runtimeEnvironmentId === host.environmentId &&
      getRepoIdFromWorktreeId(runtime.workspaceId) === repo.id
  )?.sourceRepoId
}

/** Each recipe VM checkout is a new repo on a new host, so a dismissal on the recipe's source repo covers it. */
export function useSetupScriptPromptDismissal(repo: RepoHostTarget | null): {
  dismissed: boolean
  recipeSourceIdentity: string | null
} {
  const dismissedEntries = useAppStoreKey('setupScriptPromptDismissedRepoIds')
  const recipeSourceRepoId = useAppStoreKey('ephemeralVmRuntimesByWorkspaceId', (runtimes) =>
    repo ? findRecipeSourceRepoId(repo, runtimes) : undefined
  )
  if (!repo) {
    return { dismissed: false, recipeSourceIdentity: null }
  }
  // Recipes only run from local repos.
  const recipeSourceIdentity = recipeSourceRepoId
    ? getRepoHostIdentityForParts(recipeSourceRepoId, LOCAL_EXECUTION_HOST_ID)
    : null
  return {
    dismissed:
      isSetupScriptPromptDismissed(getRepoHostIdentity(repo), dismissedEntries) ||
      (recipeSourceIdentity !== null &&
        isSetupScriptPromptDismissed(recipeSourceIdentity, dismissedEntries)),
    recipeSourceIdentity
  }
}
