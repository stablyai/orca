import {
  githubHostFromIdentityKey,
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../src/shared/github/repositories/repository-identity-key'
import { resolveGitHubWorkItemTarget } from '../../../../src/shared/github/work-items/work-item-target'
import {
  getGitRemoteProviderIdentity,
  getProjectProviderIdentity
} from '../../../../src/shared/project/host-setup/project-host-setup-projection'
import {
  getTaskRepoProjectKey,
  type TaskRepo
} from '../../../../src/shared/work-items/task-repo-selection'
import type {
  GitHubRepoSources,
  GitHubWorkItem,
  IssueSourcePreference
} from '../mobile-tasks-provider-detail-types'
import {
  hostedReposSignature,
  listTaskSourceRepos,
  reconcileRepoSelection
} from '../repositories/hosted-repo-selection'

type TaskListRepo = TaskRepo & { issueSourcePreference?: IssueSourcePreference }

export type TaskListRepoScope = {
  savedRepoKey: string
  repos?: readonly TaskListRepo[]
  githubRepoSources?: Readonly<Record<string, GitHubRepoSources>>
}

function parseSavedRepoIds(savedRepoKey: string): string[] {
  return savedRepoKey ? savedRepoKey.split('\n') : []
}

function activeGitHubSourceRepos(
  knownRepos: readonly TaskListRepo[],
  savedRepoKey: string
): TaskListRepo[] {
  const resolvedIds = reconcileRepoSelection(knownRepos, parseSavedRepoIds(savedRepoKey))
  return listTaskSourceRepos(knownRepos, resolvedIds)
}

export function activeGitHubListRepoKey(
  knownRepos: readonly TaskRepo[] | undefined,
  savedRepoKey: string
): string | undefined {
  if (!knownRepos || knownRepos.length === 0) {
    return undefined
  }
  return hostedReposSignature(activeGitHubSourceRepos(knownRepos, savedRepoKey))
}

function repoMatchesGitHubTarget(
  repo: TaskListRepo,
  item: GitHubWorkItem,
  itemTargetKey: string | null,
  mutatedRepo: TaskListRepo | undefined,
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>> | undefined
): boolean {
  const sources = githubRepoSources?.[repo.id]
  const activeSource = item.type === 'pr' ? sources?.prs : sources?.issues
  if (activeSource) {
    return itemTargetKey !== null
      ? githubRepoIdentityKey(activeSource) === itemTargetKey
      : repo.id === item.repoId
  }
  if (itemTargetKey !== null) {
    const allowUpstream = item.type === 'pr' || repo.issueSourcePreference !== 'origin'
    const remoteIsUpstream = repo.gitRemoteIdentity?.remoteName === 'upstream'
    const originIdentity = getGitRemoteProviderIdentity(repo)
    if (originIdentity) {
      const originKey = githubRepoIdentityKey(originIdentity)
      if (remoteIsUpstream) {
        if (
          originKey === itemTargetKey ||
          repoUpstreamIdentityKey(repo, originKey) === itemTargetKey
        ) {
          return allowUpstream
        }
        if (allowUpstream) {
          return false
        }
      } else {
        return (
          originKey === itemTargetKey ||
          (allowUpstream && repoUpstreamIdentityKey(repo, originKey) === itemTargetKey)
        )
      }
    }
    const canonicalKey = repo.gitRemoteIdentity?.canonicalKey?.trim().toLowerCase()
    if (canonicalKey && !originIdentity) {
      const matchesUpstream =
        Boolean(repo.upstream?.owner && repo.upstream.repo) &&
        githubRepoIdentityKey({
          ...repo.upstream!,
          host: repo.upstream!.host ?? githubHostFromIdentityKey(canonicalKey)
        }) === itemTargetKey
      if (remoteIsUpstream) {
        if (canonicalKey === itemTargetKey || matchesUpstream) {
          return allowUpstream
        }
        if (allowUpstream) {
          return false
        }
      } else {
        if (canonicalKey === itemTargetKey) {
          return true
        }
        if (matchesUpstream) {
          return allowUpstream
        }
        if (mutatedRepo?.gitRemoteIdentity?.canonicalKey?.trim().toLowerCase() !== canonicalKey) {
          return false
        }
        const canonicalHost = githubHostFromIdentityKey(canonicalKey)
        const targetHost = githubHostFromIdentityKey(itemTargetKey)
        if (canonicalHost && targetHost && canonicalHost === targetHost) {
          return false
        }
      }
    }
    if (!repo.gitRemoteIdentity) {
      if (
        !allowUpstream &&
        repo.upstream?.owner &&
        repo.upstream.repo &&
        githubRepoIdentityKey(repo.upstream) === itemTargetKey
      ) {
        return false
      }
      const providerIdentity = getProjectProviderIdentity(repo)
      if (providerIdentity) {
        if (githubRepoIdentityKey(providerIdentity) === itemTargetKey) {
          return true
        }
        // Only fall through to project-key matching when host-less upstream could belong to a GHES host.
        if (providerIdentity.host || !githubHostFromIdentityKey(itemTargetKey)) {
          return false
        }
      }
    }
  }
  if (repo.id === item.repoId) {
    return true
  }
  // Custom-hostname GHES twins without GitHub provider metadata still share a canonical remote identity.
  if (repo.gitRemoteIdentity?.canonicalKey && mutatedRepo?.gitRemoteIdentity?.canonicalKey) {
    return repo.gitRemoteIdentity.canonicalKey === mutatedRepo.gitRemoteIdentity.canonicalKey
  }
  return (
    mutatedRepo !== undefined &&
    !repo.gitRemoteIdentity &&
    !mutatedRepo.gitRemoteIdentity &&
    getTaskRepoProjectKey(repo) === getTaskRepoProjectKey(mutatedRepo)
  )
}

export function isGitHubItemInActiveListRepos(
  item: GitHubWorkItem,
  current: TaskListRepoScope
): boolean {
  const knownRepos = current.repos ?? []
  if (knownRepos.length === 0) {
    const selectedIds = parseSavedRepoIds(current.savedRepoKey)
    return selectedIds.length === 0 || selectedIds.includes(item.repoId)
  }
  const activeRepos = activeGitHubSourceRepos(knownRepos, current.savedRepoKey)
  if (activeRepos.length === 0) {
    return false
  }
  const target = resolveGitHubWorkItemTarget(item)
  const itemTargetKey = target ? githubRepoIdentityKey(target.repository) : null
  const mutatedRepo = knownRepos.find((repo) => repo.id === item.repoId)
  return activeRepos.some((repo) =>
    repoMatchesGitHubTarget(repo, item, itemTargetKey, mutatedRepo, current.githubRepoSources)
  )
}

export function hasOverlappingActiveRepos(
  capturedRepoKey: string,
  currentRepoKey: string,
  repos: readonly TaskRepo[] | undefined
): boolean {
  const knownRepos = repos ?? []
  if (knownRepos.length === 0) {
    const capturedIds = parseSavedRepoIds(capturedRepoKey)
    const currentIds = parseSavedRepoIds(currentRepoKey)
    if (capturedIds.length === 0 || currentIds.length === 0) {
      return true
    }
    const currentSet = new Set(currentIds)
    return capturedIds.some((id) => currentSet.has(id))
  }
  const capturedRepos = activeGitHubSourceRepos(knownRepos, capturedRepoKey)
  const currentRepos = activeGitHubSourceRepos(knownRepos, currentRepoKey)
  if (capturedRepos.length === 0 || currentRepos.length === 0) {
    return false
  }
  const currentIds = new Set(currentRepos.map((repo) => repo.id))
  const currentProjectKeys = new Set(currentRepos.map(getTaskRepoProjectKey))
  return capturedRepos.some(
    (repo) => currentIds.has(repo.id) || currentProjectKeys.has(getTaskRepoProjectKey(repo))
  )
}
