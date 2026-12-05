import { useGitHubOperationOwner } from '@/lib/work-items/github/useGitHubOperationScope'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import {
  resolveGitHubItemUrlRepository,
  type GitHubWorkItemTarget
} from '../../../../../shared/github/work-items/work-item-target'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import { getWorkItemDetailsCacheKey } from './work-item-details-cache'

import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createContext, useContext, useMemo } from 'react'

export const GitHubWorkItemTargetContext = createContext<{
  resource: GitHubWorkItemTarget
  target: RuntimeClientTarget
  sourceContext?: TaskSourceContext | null
} | null>(null)

export function useGitHubWorkItemTarget() {
  return useContext(GitHubWorkItemTargetContext)
}

export function useGitHubItemTargetIdentity({
  workItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  bindingKey
}: {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubOwnerRepo
  bindingKey?: string
}) {
  const owner = useGitHubOperationOwner({ repoId: effectiveRepoId, repoPath, sourceContext })
  const issueSourcePreference = owner.issueSourcePreference
  const canUseDetailsRepoContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const repository = useMemo(
    () =>
      workItem
        ? workItem.type === 'pr'
          ? resolvePullRequestRepo(workItem, projectOrigin)
          : (projectOrigin ?? resolveGitHubItemUrlRepository(workItem))
        : null,
    [projectOrigin, workItem]
  )
  const resource = useMemo(
    () =>
      workItem && repository
        ? { repository: repository, type: workItem.type, number: workItem.number }
        : null,
    [workItem, repository]
  )
  const operationScope = bindingKey ?? owner.scope
  // A pull request outside every project (All of GitHub) is read by slug on the runtime that found it.
  const slugOnly = !!workItem && !effectiveRepoId && !canUseDetailsRepoContext && !!repository
  const detailsCacheKey = useMemo(() => {
    if (slugOnly && workItem && repository) {
      return getWorkItemDetailsCacheKey({
        repoPath: '',
        repoId: '',
        issueSourcePreference: undefined,
        sourceCacheScope: JSON.stringify(['slug', workItem.repoHostId ?? 'local']),
        type: workItem.type,
        number: workItem.number,
        ownerRepo: repository
      })
    }
    if (!workItem || !effectiveRepoId || !canUseDetailsRepoContext) {
      return null
    }
    return getWorkItemDetailsCacheKey({
      repoPath: repoPath ?? '',
      repoId: effectiveRepoId,
      issueSourcePreference,
      sourceContext,
      sourceCacheScope:
        sourceContext?.provider === 'github'
          ? `${getTaskSourceCacheScope(sourceContext)}::${operationScope}`
          : operationScope,
      type: workItem.type,
      number: workItem.number,
      ownerRepo: repository,
      bindingKey
    })
  }, [
    slugOnly,
    canUseDetailsRepoContext,
    repoPath,
    effectiveRepoId,
    sourceContext,
    workItem,
    issueSourcePreference,
    repository,
    operationScope,
    bindingKey
  ])

  return {
    resource,
    detailsCacheKey,
    slugOnly,
    canUseDetailsRepoContext,
    operationTarget: owner.target,
    expectedGhAccount: owner.expectedGhAccount
  }
}

export function useGitHubItemTargetContext({
  resource,
  effectiveRepoId,
  sourceContext
}: {
  resource: GitHubWorkItemTarget | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
}) {
  const owner = useGitHubOperationOwner({ repoId: effectiveRepoId, sourceContext })
  return useMemo(
    () =>
      resource && effectiveRepoId
        ? {
            resource,
            target: owner.target,
            sourceContext
          }
        : null,
    [resource, effectiveRepoId, sourceContext, owner]
  )
}
