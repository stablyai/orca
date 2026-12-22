import { useMemo } from 'react'
import { normalizeGhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { useShallow } from '@/store/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { resolveGitHubRepoOperationOwner } from '@/lib/work-items/github/github-source-runtime-context'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'

type GitHubOperationOwnerArgs = {
  target?: RuntimeClientTarget | null
  repoId?: string | null
  repoPath?: string | null
  sourceContext?: TaskSourceContext | null
}

function selectGitHubOperationOwner(
  state: Pick<AppState, 'repos' | 'settings'>,
  args: GitHubOperationOwnerArgs
) {
  const environment =
    args.target?.kind === 'local' && isWebClientLocation()
      ? getActiveWebEnvironmentOrNull('loaded')
      : null
  const requested = environment
    ? { kind: 'environment' as const, environmentId: environment.id }
    : args.target
  const { repo, target } = resolveGitHubRepoOperationOwner(state, {
    ...args,
    target: requested
  })
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  return {
    environmentId,
    hasRepo: repo !== null,
    accountBound: repo?.ghAccount !== undefined,
    accountHost: repo?.ghAccount?.host,
    accountUser: repo?.ghAccount?.user,
    issueSourcePreference: repo?.issueSourcePreference,
    scope: JSON.stringify([
      target.kind,
      environmentId,
      args.repoId,
      args.repoPath,
      repo?.id,
      repo?.path,
      repo?.executionHostId,
      repo?.connectionId,
      repo?.ghAccount,
      repo?.issueSourcePreference,
      args.sourceContext,
      environmentId ? getRuntimeEnvironmentRevision(environmentId) : null,
      environmentId ? getRuntimeEnvironmentConnectionGeneration(environmentId) : null
    ])
  }
}

export function useGitHubOperationOwner(args: GitHubOperationOwnerArgs) {
  const selected = useAppStore(useShallow((state) => selectGitHubOperationOwner(state, args)))
  return useMemo(
    () => ({
      ...selected,
      expectedGhAccount: !selected.hasRepo
        ? undefined
        : selected.accountBound
          ? (normalizeGhAccountBinding({
              host: selected.accountHost,
              user: selected.accountUser
            }) ?? undefined)
          : null,
      target: selected.environmentId
        ? { kind: 'environment' as const, environmentId: selected.environmentId }
        : { kind: 'local' as const }
    }),
    [selected]
  )
}

export function useGitHubOperationScope(
  target: RuntimeClientTarget,
  repoId?: string | null,
  repoPath?: string | null
): string {
  return useGitHubOperationOwner({ target, repoId, repoPath }).scope
}

const NO_SCOPES: string[] = []

/** {@link useGitHubOperationScope} for many targets; the same target yields the same scope. */
export function useGitHubOperationScopes(targets: readonly RuntimeClientTarget[]): string[] {
  // The runtime fields announce the pairing and connection changes a scope reads outside the store.
  return useAppStoreFieldsWhen(
    targets.length > 0,
    ['repos', 'settings', 'runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    useShallow((state) =>
      targets.map((target) => selectGitHubOperationOwner(state, { target }).scope)
    ),
    NO_SCOPES
  )
}
