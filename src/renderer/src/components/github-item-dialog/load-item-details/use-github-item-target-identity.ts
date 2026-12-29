import { useGitHubOperationOwner } from '@/lib/work-items/github/useGitHubOperationScope'
import {
  canUseGitHubRepoContext,
  getGitHubRuntimeRepoId
} from '@/lib/work-items/github/github-source-runtime-context'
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

import { useMemo } from 'react'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { GITHUB_CHANGE_ISSUE_COMMENT_CAPABILITY } from '#shared/work-items/task-source-runtime-capabilities'
import { captureHostIdentityFence } from '@/runtime/rpc/environment-revisions/host-identity-fence'
import type { TaskBinding } from '@/store/github/task-records/task-record-model'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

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
      workItem && repository ? { repository, type: workItem.type, number: workItem.number } : null,
    [workItem, repository]
  )
  const operationScope = bindingKey ?? owner.scope
  const detailsCacheKey = useMemo(() => {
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
    canUseDetailsRepoContext,
    operationTarget: owner.target,
    expectedGhAccount: owner.expectedGhAccount
  }
}

export function useGitHubItemTargetContext({
  resource,
  effectiveRepoId,
  sourceContext,
  detailsCacheKey,
  expectedGhAccount,
  target,
  refreshTask,
  binding
}: {
  resource: GitHubWorkItemTarget | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  detailsCacheKey: string | null
  expectedGhAccount: ReturnType<typeof useGitHubOperationOwner>['expectedGhAccount']
  target: RuntimeClientTarget
  refreshTask?: () => Promise<void>
  binding?: TaskBinding
}) {
  const remoteSupported = useRuntimeEnvironmentCapability(
    resource?.type === 'issue' && target.kind === 'environment' ? target.environmentId : null,
    GITHUB_CHANGE_ISSUE_COMMENT_CAPABILITY
  )
  return useMemo(() => {
    if (!resource || !effectiveRepoId) {
      return null
    }
    const context = { resource, target, sourceContext }
    if (resource.type !== 'issue' || !detailsCacheKey || expectedGhAccount === undefined) {
      return context
    }
    const fence = binding?.observation.fence ?? captureHostIdentityFence({ target, at: 'local' })
    return {
      ...context,
      issueComments: {
        supported: target.kind === 'local' || remoteSupported,
        refreshTask,
        cacheKey: detailsCacheKey,
        repo: getGitHubRuntimeRepoId(sourceContext, effectiveRepoId),
        expectedGhAccount,
        fence
      }
    }
  }, [
    resource,
    effectiveRepoId,
    sourceContext,
    target,
    binding,
    remoteSupported,
    refreshTask,
    detailsCacheKey,
    expectedGhAccount
  ])
}
