import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { HostPRCache } from '../../github/pull-requests/refresh/host-pr-cache-backfill'
import { getWorktreeCreatePrefetchGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeCommandsDeps } from '../construction/runtime-commands-contract'
import {
  LazyRuntimeRepositoryHooksCommands,
  LazyRuntimeRepositoryIssueCommand
} from './lazy-runtime-repository-review-commands'
import { RuntimeReviewCommands } from './runtime-review-commands'

export type RepositoryControls = {
  reviews: RuntimeReviewCommands
  repositoryHooks: LazyRuntimeRepositoryHooksCommands
  repositoryIssueCommand: LazyRuntimeRepositoryIssueCommand
}

/** Wires a repository's hosted reviews, orca.yaml hooks and issue command. */
export function createRepositoryControls(
  { host, catalog, workspaces }: Pick<RuntimeCommandsDeps, 'host' | 'catalog' | 'workspaces'>,
  getPRCache: () => HostPRCache | null
): RepositoryControls {
  return {
    reviews: new RuntimeReviewCommands({
      getStore: () => host.store,
      resolveRepo: (selector) => catalog.resolveRepoSelector(selector),
      getLocalGitArgs: (repo) => catalog.getLocalGitExecutionOptionArgs(repo),
      resolveTarget: (args) => catalog.resolveHostedReviewTarget(args),
      getExecutionOptions: (repo, admissionTier) =>
        catalog.getHostedReviewExecutionOptions(repo, admissionTier),
      getStats: () => host.inputs.stats,
      getPRCache
    }),
    repositoryHooks: new LazyRuntimeRepositoryHooksCommands({
      resolveRepo: (selector) => catalog.resolveRepoSelector(selector),
      resolveProjectGroupOwner: (groupId) => {
        const group = host.store?.getProjectGroups().find((entry) => entry.id === groupId)
        return group ? projectGroupHookOwner(group) : null
      },
      readCreateSourceHooks: async (repo, source) => {
        const { readCreateSourceSetupHooks } =
          await import('../../workspace-hooks/create-source-setup-hooks')
        return readCreateSourceSetupHooks({
          repo,
          source,
          runtime: workspaces().remoteFetches,
          gitOptions: getWorktreeCreatePrefetchGitOptions(host.requireStore(), repo)
        })
      }
    }),
    repositoryIssueCommand: new LazyRuntimeRepositoryIssueCommand({
      resolveRepo: (selector) => catalog.resolveRepoSelector(selector),
      getLocalGitArgs: (repo) => catalog.getLocalGitExecutionOptionArgs(repo),
      getStore: () => host.store
    })
  }
}
