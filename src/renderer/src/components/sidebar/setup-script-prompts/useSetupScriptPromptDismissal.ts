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

function findRecipeSourceRepoId(
  repo: RepoHostTarget,
  runtimes: Record<string, EphemeralVmWorkspaceRuntime>
): string | undefined {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  if (host?.kind !== 'runtime') {
    return undefined
  }
  return Object.values(runtimes).find(
    (runtime) => runtime.runtimeEnvironmentId === host.environmentId
  )?.sourceRepoId
}

/** Each recipe VM checkout is a new repo on a new host, so its dismissal lives on the recipe's source repo. */
export function useSetupScriptPromptDismissal(repo: RepoHostTarget | null): {
  dismissed: boolean
  dismissalIdentity: string | null
} {
  const dismissedEntries = useAppStoreKey('setupScriptPromptDismissedRepoIds')
  const recipeSourceRepoId = useAppStoreKey('ephemeralVmRuntimesByWorkspaceId', (runtimes) =>
    repo ? findRecipeSourceRepoId(repo, runtimes) : undefined
  )
  if (!repo) {
    return { dismissed: false, dismissalIdentity: null }
  }
  const repoHostIdentity = getRepoHostIdentity(repo)
  // Recipes only run from local repos.
  const dismissalIdentity = recipeSourceRepoId
    ? getRepoHostIdentityForParts(recipeSourceRepoId, LOCAL_EXECUTION_HOST_ID)
    : repoHostIdentity
  return {
    dismissed: [dismissalIdentity, repoHostIdentity].some((identity) =>
      isSetupScriptPromptDismissed(identity, dismissedEntries)
    ),
    dismissalIdentity
  }
}
