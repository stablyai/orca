import { useMemo } from 'react'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { useGitHubOperationOwner } from './useGitHubOperationScope'
import { useGitHubWorkItemTarget } from '@/components/github-item-dialog/load-item-details/github-work-item-target-context'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import {
  splitGitHubLabelEntries,
  toGitHubLabelEntries,
  type GitHubLabelEntry,
  type GitHubLabelListItem
} from '../../../../../shared/github/work-items/label-colors'
import { createMetadataRequestStore } from '../metadata/metadata-request-cache'
import { useMetadataListRequest, type MetadataListState } from '../metadata/useMetadataListRequest'

type GitHubMetadataOptions = {
  /** The repo owner's transport; absent reads through this app. */
  target?: RuntimeClientTarget | null
  ownerRepo?: GitHubOwnerRepo | null
  /** Mounted by a click (a popover, New issue): may start a stopped WSL distro (E9). */
  wakeWslDistro?: boolean
}

// A waking read has its own entry: a passive refusal's failure memory or in-flight read can't answer it.
function metadataRequestKey(cacheKey: string | null, wakeWslDistro: boolean | undefined) {
  return cacheKey && wakeWslDistro ? `${cacheKey}\0wake` : cacheKey
}

export type RepoLabelsMetadataState = MetadataListState<string> & {
  labelColors: Record<string, string>
}

export type RepoLabelsMetadataView = MetadataListState<string> & {
  labelColors?: Readonly<Record<string, string>>
}

const EMPTY_LABELS: GitHubLabelEntry[] = []
const ghLabelStore = createMetadataRequestStore<GitHubLabelEntry[]>()
const ghAssigneeStore = createMetadataRequestStore<GitHubAssignableUser[]>()

export function useRepoLabels(
  repoPath: string | null,
  repoId?: string | null,
  options?: GitHubMetadataOptions
): RepoLabelsMetadataState {
  const bound = useGitHubWorkItemTarget()
  const owner = useGitHubOperationOwner({
    target: bound?.target ?? options?.target,
    repoId,
    repoPath,
    sourceContext: bound?.sourceContext
  })
  const target = owner.target
  const runtimeEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const repoSelector = runtimeEnvironmentId
    ? (getGitHubRuntimeRepoId(bound?.sourceContext, repoId) ?? repoPath ?? '')
    : (repoId ?? repoPath ?? '')
  const ownerRepo = options?.ownerRepo ?? bound?.resource.repository
  const operationScope = owner.scope
  const repositoryKey = ownerRepo
    ? `${repoSelector}::${githubRepoIdentityKey(ownerRepo)}::${bound?.sourceContext ? getTaskSourceCacheScope(bound.sourceContext) : ''}::${operationScope}`
    : `${repoSelector}::${operationScope}`
  const cacheKey = metadataRequestKey(
    repoPath || repoId
      ? runtimeEnvironmentId
        ? `runtime:${runtimeEnvironmentId}:${repositoryKey}`
        : repositoryKey
      : null,
    options?.wakeWslDistro
  )

  const result = useMetadataListRequest<GitHubLabelEntry>({
    cacheKey,
    store: ghLabelStore,
    errorFallback: 'Failed to load labels',
    load: async () => {
      const items = await callGitHubTargetOperation<GitHubLabelListItem[]>({
        target,
        ownerRepo,
        expectedGhAccount: owner.expectedGhAccount,
        method: 'github.listLabels',
        params: { repo: repoSelector, includeColors: true },
        timeoutMs: 15_000,
        local: (exact) =>
          window.api.gh.listLabels({
            repoPath: repoPath ?? '',
            repoId: repoId ?? undefined,
            ...(bound?.sourceContext ? { sourceContext: bound.sourceContext } : {}),
            ...exact,
            includeColors: true,
            ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
          })
      })
      return toGitHubLabelEntries(items)
    }
  })
  const resolved = result.resolvedKey === cacheKey ? result.data : EMPTY_LABELS
  const { labels: data, labelColors } = useMemo(() => splitGitHubLabelEntries(resolved), [resolved])
  return {
    data,
    labelColors,
    error: result.error,
    loading:
      result.loading || (cacheKey !== null && result.resolvedKey !== cacheKey && !result.error)
  }
}

export function useRepoAssignees(
  repoPath: string | null,
  repoId?: string | null,
  options?: GitHubMetadataOptions
): MetadataListState<GitHubAssignableUser> {
  const bound = useGitHubWorkItemTarget()
  const owner = useGitHubOperationOwner({
    target: bound?.target ?? options?.target,
    repoId,
    repoPath,
    sourceContext: bound?.sourceContext
  })
  const target = owner.target
  const runtimeEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const repoSelector = runtimeEnvironmentId
    ? (getGitHubRuntimeRepoId(bound?.sourceContext, repoId) ?? repoPath ?? '')
    : (repoId ?? repoPath ?? '')
  const ownerRepo = options?.ownerRepo ?? bound?.resource.repository
  const operationScope = owner.scope
  const repositoryKey = ownerRepo
    ? `${repoSelector}::${githubRepoIdentityKey(ownerRepo)}::${bound?.sourceContext ? getTaskSourceCacheScope(bound.sourceContext) : ''}::${operationScope}`
    : `${repoSelector}::${operationScope}`
  const cacheKey = metadataRequestKey(
    repoPath || repoId
      ? runtimeEnvironmentId
        ? `runtime:${runtimeEnvironmentId}:${repositoryKey}`
        : repositoryKey
      : null,
    options?.wakeWslDistro
  )

  const result = useMetadataListRequest({
    cacheKey,
    store: ghAssigneeStore,
    errorFallback: 'Failed to load assignees',
    load: async () => {
      return callGitHubTargetOperation<GitHubAssignableUser[]>({
        target,
        ownerRepo,
        expectedGhAccount: owner.expectedGhAccount,
        method: 'github.listAssignableUsers',
        params: { repo: repoSelector },
        timeoutMs: 15_000,
        local: (exact) =>
          window.api.gh.listAssignableUsers({
            repoPath: repoPath ?? '',
            repoId: repoId ?? undefined,
            ...(bound?.sourceContext ? { sourceContext: bound.sourceContext } : {}),
            ...exact,
            ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
          })
      })
    }
  })
  return {
    ...result,
    data: result.resolvedKey === cacheKey ? result.data : [],
    loading:
      result.loading || (cacheKey !== null && result.resolvedKey !== cacheKey && !result.error)
  }
}
