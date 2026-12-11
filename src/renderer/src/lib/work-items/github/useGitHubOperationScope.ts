import { useMemo } from 'react'
import { normalizeGhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { useShallow } from 'zustand/react/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getLoadedActiveWebEnvironmentId } from '@/web/runtime/client/web-active-environment-ref'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { resolveGitHubRepoOperationOwner } from '@/lib/work-items/github/github-source-runtime-context'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'

export function useGitHubOperationOwner(args: {
  target?: RuntimeClientTarget | null
  repoId?: string | null
  repoPath?: string | null
  sourceContext?: TaskSourceContext | null
}) {
  const selected = useAppStore(
    useShallow((state) => {
      const activeWebEnvironmentId =
        args.target?.kind === 'local' && isWebClientLocation()
          ? getLoadedActiveWebEnvironmentId()
          : null
      const requested = activeWebEnvironmentId
        ? { kind: 'environment' as const, environmentId: activeWebEnvironmentId }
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
    })
  )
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
