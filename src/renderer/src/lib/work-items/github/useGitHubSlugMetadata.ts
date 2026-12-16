import { useGitHubOperationScope } from './useGitHubOperationScope'
import { useMemo } from 'react'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import {
  clearMetadataRequestStore,
  createMetadataRequestStore
} from '../metadata/metadata-request-cache'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import {
  normalizeGitHubLabelColor,
  type GitHubLabelEntry
} from '../../../../../shared/github/work-items/label-colors'
import { useMetadataListRequest, type MetadataListState } from '../metadata/useMetadataListRequest'
import type { RepoLabelsMetadataState } from './useGitHubRepoMetadata'

const slugLabelStore = createMetadataRequestStore<GitHubLabelEntry[]>()
const slugAssigneeStore = createMetadataRequestStore<GitHubAssignableUser[]>()

export function clearGitHubSlugMetadataCache(): void {
  clearMetadataRequestStore(slugLabelStore)
  clearMetadataRequestStore(slugAssigneeStore)
}

export function useRepoLabelsBySlug(
  owner: string | null,
  repo: string | null,
  ownerTarget?: RuntimeClientTarget | null,
  host?: string
): RepoLabelsMetadataState {
  const target: RuntimeClientTarget = ownerTarget ?? { kind: 'local' }
  const authority = useGitHubOperationScope(target)
  const selectedOwner = owner ?? ''
  const selectedRepo = repo ?? ''
  const repositoryKey =
    owner && repo ? `${githubRepoIdentityKey({ owner, repo, host })}::${authority}` : null
  const cacheKey =
    repositoryKey && target.kind === 'environment'
      ? `runtime:${target.environmentId}:${repositoryKey}`
      : repositoryKey

  const result = useMetadataListRequest<GitHubLabelEntry>({
    cacheKey,
    store: slugLabelStore,
    errorFallback: 'Failed to load labels',
    load: () =>
      gitHubSlugApiForTarget(target)
        .listLabelsBySlug({
          owner: selectedOwner,
          repo: selectedRepo,
          host: githubProjectHost(host)
        })
        .then((res) => {
          if (!res.ok) {
            throw new Error(res.error.message)
          }
          return res.labels.map((name) => {
            const color = normalizeGitHubLabelColor(res.labelColors?.[name])
            return color ? { name, color } : { name }
          })
        })
  })
  const data = useMemo(() => result.data.map((entry) => entry.name), [result.data])
  const labelColors = useMemo(() => {
    const colors: Record<string, string> = {}
    for (const entry of result.data) {
      if (entry.color) {
        colors[entry.name] = entry.color
      }
    }
    return colors
  }, [result.data])
  return {
    data,
    labelColors,
    loading: result.loading,
    error: result.error
  }
}

export function useRepoAssigneesBySlug(
  owner: string | null,
  repo: string | null,
  seedLogins?: string[],
  ownerTarget?: RuntimeClientTarget | null,
  host?: string
): MetadataListState<GitHubAssignableUser> {
  const seedKey = (seedLogins ?? []).slice().sort().join(',')
  const target: RuntimeClientTarget = ownerTarget ?? { kind: 'local' }
  const authority = useGitHubOperationScope(target)
  const selectedOwner = owner ?? ''
  const selectedRepo = repo ?? ''
  const repositoryKey =
    owner && repo ? `${githubRepoIdentityKey({ owner, repo, host })}::${authority}` : null
  const cacheKey = repositoryKey
    ? target.kind === 'environment'
      ? `runtime:${target.environmentId}:${repositoryKey}`
      : repositoryKey
    : null
  const args = {
    owner: selectedOwner,
    repo: selectedRepo,
    host: githubProjectHost(host)
  }

  const base = useMetadataListRequest({
    cacheKey,
    store: slugAssigneeStore,
    errorFallback: 'Failed to load assignees',
    load: () =>
      gitHubSlugApiForTarget(target)
        .listAssignableUsersBySlug(args)
        .then((res) => {
          if (!res.ok) {
            throw new Error(res.error.message)
          }
          return res.users
        })
  })
  const data = useMemo(() => {
    if (!cacheKey || base.resolvedKey !== cacheKey || !seedKey) {
      return base.data
    }
    const users = [...base.data]
    const seen = new Set(users.map((user) => user.login))
    for (const login of seedKey.split(',')) {
      if (!seen.has(login)) {
        users.push({ login, name: null, avatarUrl: '' })
        seen.add(login)
      }
    }
    return users
  }, [base.data, base.resolvedKey, cacheKey, seedKey])
  return { data, loading: base.loading, error: base.error }
}
