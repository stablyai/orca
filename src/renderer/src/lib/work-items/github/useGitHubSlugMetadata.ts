import { useGitHubOperationScope, useGitHubOperationScopes } from './useGitHubOperationScope'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import {
  clearMetadataRequestStore,
  createMetadataRequestStore,
  getFreshMetadata,
  loadMetadata
} from '../metadata/metadata-request-cache'
import { callGitHubTargetOperation } from './github-work-item-target-request'
import { isRuntimeConnectionChangedError } from '@/runtime/files/mutations/runtime-file-mutation-rpc'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { forEachFairlyWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import {
  getGitHubLabelColor,
  normalizeGitHubLabelColor,
  splitGitHubLabelEntries,
  toGitHubLabelEntries,
  type GitHubLabelEntry,
  type GitHubLabelListItem
} from '../../../../../shared/github/work-items/label-colors'
import { useMetadataListRequest, type MetadataListState } from '../metadata/useMetadataListRequest'
import type { RepoLabelsMetadataState } from './useGitHubRepoMetadata'

const slugLabelStore = createMetadataRequestStore<GitHubLabelEntry[]>()
const slugAssigneeStore = createMetadataRequestStore<GitHubAssignableUser[]>()

export function clearGitHubSlugMetadataCache(): void {
  clearMetadataRequestStore(slugLabelStore)
  clearMetadataRequestStore(slugAssigneeStore)
}

const LABELS_ERROR_FALLBACK = 'Failed to load labels'
// Below a host's four shared gh slots, so one batch cannot hold them all.
const MAX_CONCURRENT_LABEL_SOURCES = 3

export type GitHubLabelSource = {
  repository: GitHubRepositoryIdentity
  /** The host that owns the repo. */
  target: RuntimeClientTarget
  /** Set when the repo is bound to a `gh` account, which slug reads ignore. */
  boundRepo?: { id: string; path: string; hostId: ExecutionHostId; account: GhAccountBinding }
}

function slugLabelsCacheKey(
  { repository, target, boundRepo }: GitHubLabelSource,
  authority: string
): string {
  const account = boundRepo
    ? `::${JSON.stringify([boundRepo.account.host, boundRepo.account.user])}`
    : ''
  const repositoryKey = `${githubRepoIdentityKey(repository)}::${authority}${account}`
  return target.kind === 'environment'
    ? `runtime:${target.environmentId}:${repositoryKey}`
    : repositoryKey
}

async function loadSlugLabels({
  repository,
  target
}: GitHubLabelSource): Promise<GitHubLabelEntry[]> {
  const res = await gitHubSlugApiForTarget(target).listLabelsBySlug({
    owner: repository.owner,
    repo: repository.repo,
    host: githubProjectHost(repository.host)
  })
  if (!res.ok) {
    throw new Error(res.error.message)
  }
  return res.labels.map((name) => {
    const color = normalizeGitHubLabelColor(getGitHubLabelColor(res.labelColors, name))
    return color ? { name, color } : { name }
  })
}

async function loadBoundRepoLabels(
  { repository, target }: GitHubLabelSource,
  { id, path, hostId, account }: NonNullable<GitHubLabelSource['boundRepo']>
): Promise<GitHubLabelEntry[]> {
  const items = await callGitHubTargetOperation<GitHubLabelListItem[]>({
    target,
    ownerRepo: repository,
    expectedGhAccount: account,
    method: 'github.listLabels',
    params: { repo: id, includeColors: true },
    timeoutMs: 15_000,
    local: (exact) =>
      window.api.gh.listLabels({
        repoPath: path,
        repoId: id,
        // Local and SSH rows can share both the id and the path.
        repoOwnerExecutionHostId: hostId,
        ...exact,
        includeColors: true
      })
  })
  return toGitHubLabelEntries(items)
}

async function loadSourceLabels(source: GitHubLabelSource): Promise<GitHubLabelEntry[]> {
  // The repo read reports a failure as an empty list, so let the slug read tell the two apart.
  const labels = source.boundRepo
    ? await loadBoundRepoLabels(source, source.boundRepo).catch((error: unknown) => {
        // A replaced runtime must not receive a read meant for the previous one.
        if (isRuntimeConnectionChangedError(error)) {
          throw error
        }
        return []
      })
    : []
  return labels.length > 0 ? labels : loadSlugLabels(source)
}

export function useRepoLabelsBySlug(
  owner: string | null,
  repo: string | null,
  ownerTarget?: RuntimeClientTarget | null,
  host?: string
): RepoLabelsMetadataState {
  const target: RuntimeClientTarget = ownerTarget ?? { kind: 'local' }
  const authority = useGitHubOperationScope(target)
  const source = { repository: { owner: owner ?? '', repo: repo ?? '', host }, target }

  const result = useMetadataListRequest<GitHubLabelEntry>({
    cacheKey: owner && repo ? slugLabelsCacheKey(source, authority) : null,
    store: slugLabelStore,
    errorFallback: LABELS_ERROR_FALLBACK,
    load: () => loadSlugLabels(source)
  })
  const { labels: data, labelColors } = useMemo(
    () => splitGitHubLabelEntries(result.data),
    [result.data]
  )
  return {
    data,
    labelColors,
    loading: result.loading,
    error: result.error
  }
}

// Cache keys never contain NUL: their free text is JSON-encoded.
const KEY_SEPARATOR = '\0'

function splitRequestKey(requestKey: string): string[] {
  return requestKey ? requestKey.split(KEY_SEPARATOR) : []
}

type SourceLabels = { labels: GitHubLabelEntry[]; error: string | null }

/** Labels of every source as each settles; `error` is set only when no source gave any. */
export function useRepoLabelsBySources(sources: readonly GitHubLabelSource[]): {
  labelsBySource: GitHubLabelEntry[][]
  loading: boolean
  error: string | null
} {
  const authorities = useGitHubOperationScopes(sources.map(({ target }) => target))
  const sourceByKey = new Map(
    sources.map((source, index) => [slugLabelsCacheKey(source, authorities[index]), source])
  )
  const requestKey = [...sourceByKey.keys()].join(KEY_SEPARATOR)
  const [settled, setSettled] = useState<ReadonlyMap<string, SourceLabels>>(new Map())
  const getSource = useEffectEvent((key: string) => sourceByKey.get(key))

  // Before paint, so expired labels are never shown or selectable while they reload.
  useLayoutEffect(() => {
    setSettled(
      new Map(
        splitRequestKey(requestKey).flatMap((key) => {
          const cached = getFreshMetadata(slugLabelStore, key)
          return cached ? [[key, { labels: cached.data, error: null }] as const] : []
        })
      )
    )
  }, [requestKey])

  useEffect(() => {
    let cancelled = false
    const requests = splitRequestKey(requestKey).flatMap((key) => {
      const source = getSource(key)
      return source ? [{ key, source }] : []
    })
    void forEachFairlyWithConcurrency(
      requests,
      MAX_CONCURRENT_LABEL_SOURCES,
      ({ source: { target } }) => (target.kind === 'environment' ? target.environmentId : ''),
      async ({ key, source }) => {
        if (cancelled) {
          return
        }
        const result = await loadMetadata(slugLabelStore, key, () => loadSourceLabels(source)).then(
          (labels): SourceLabels => ({ labels, error: null }),
          (error: unknown): SourceLabels => ({
            labels: [],
            error: readIpcErrorDetail(error) ?? LABELS_ERROR_FALLBACK
          })
        )
        if (!cancelled) {
          setSettled((current) => new Map(current).set(key, result))
        }
      }
    )
    return () => {
      cancelled = true
    }
  }, [requestKey])

  return useMemo(() => {
    const keys = splitRequestKey(requestKey)
    const results = keys.flatMap((key) => settled.get(key) ?? [])
    const labelsBySource = results.map(({ labels }) => labels)
    return {
      labelsBySource,
      loading: results.length < keys.length,
      error: labelsBySource.some((labels) => labels.length > 0)
        ? null
        : (results.find(({ error }) => error !== null)?.error ?? null)
    }
  }, [requestKey, settled])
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
