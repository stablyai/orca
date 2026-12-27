import type { PRComment } from '#shared/github/comments/comment-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../repositories/github-repository-identity'

import { githubHostExecOptions } from '../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'

const WORK_ITEM_PARTICIPANTS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $isPr: Boolean!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) @include(if: $isPr) {
      participants(first: 100) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
      }
    }
    issue(number: $number) @skip(if: $isPr) {
      participants(first: 100) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
      }
    }
  }
}`

function mergeGitHubUsers(users: GitHubAssignableUser[]): GitHubAssignableUser[] {
  const byLogin = new Map<string, GitHubAssignableUser>()
  for (const user of users) {
    if (!user.login) {
      continue
    }
    const key = user.login.toLowerCase()
    const existing = byLogin.get(key)
    if (existing) {
      byLogin.set(key, {
        login: existing.login,
        name: existing.name ?? user.name ?? null,
        avatarUrl: existing.avatarUrl || user.avatarUrl || ''
      })
      continue
    }
    byLogin.set(key, {
      login: user.login,
      name: user.name ?? null,
      avatarUrl: user.avatarUrl ?? ''
    })
  }
  return Array.from(byLogin.values())
}

export async function getWorkItemParticipants(
  repoPath: string,
  item: Pick<GitHubWorkItem, 'number' | 'type'>,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubAssignableUser[]> {
  if (!repository) {
    return []
  }
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
    return []
  }
  try {
    noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
    let stdout: string
    try {
      ;({ stdout } = await ghExecFileAsync(
        [
          'api',
          'graphql',
          '-f',
          `query=${WORK_ITEM_PARTICIPANTS_QUERY}`,
          '-f',
          `owner=${repository.owner}`,
          '-f',
          `repo=${repository.repo}`,
          '-F',
          `number=${item.number}`,
          '-F',
          `isPr=${item.type === 'pr'}`
        ],
        ghOptions
      ))
    } catch (error) {
      stdout = extractExecError(error).stdout
      if (!stdout) {
        return []
      }
    }
    const data = JSON.parse(stdout) as {
      data?: {
        repository?: {
          pullRequest?: { participants?: { nodes?: GitHubAssignableUser[] } } | null
          issue?: { participants?: { nodes?: GitHubAssignableUser[] } } | null
        }
      }
    }
    const nodes =
      data.data?.repository?.pullRequest?.participants?.nodes ??
      data.data?.repository?.issue?.participants?.nodes ??
      []
    return nodes
      .map((user) => ({
        login: user.login,
        name: user.name ?? null,
        avatarUrl: user.avatarUrl ?? ''
      }))
      .filter((user) => user.login)
  } catch {
    return []
  }
}

function parseGitHubUsersResponse(stdout: string): GitHubAssignableUser[] {
  if (!stdout.trim()) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(stdout)
    const data = parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : null
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return []
    }
    const users: GitHubAssignableUser[] = []
    for (const entry of Object.values(data)) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        !('login' in entry) ||
        typeof entry.login !== 'string' ||
        !entry.login
      ) {
        continue
      }
      users.push({
        login: entry.login,
        name: 'name' in entry && typeof entry.name === 'string' ? entry.name : null,
        avatarUrl:
          'avatarUrl' in entry && typeof entry.avatarUrl === 'string' ? entry.avatarUrl : ''
      })
    }
    return users
  } catch {
    return []
  }
}

async function getGitHubUsersByLogin(
  repoPath: string,
  logins: string[],
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubAssignableUser[]> {
  if (!repository) {
    return []
  }
  const uniqueLogins = Array.from(
    new Set(
      logins
        .map((login) => login.trim())
        .filter((login) => {
          const normalized = login.toLowerCase()
          return (
            Boolean(normalized) &&
            normalized !== 'ghost' &&
            !normalized.endsWith('[bot]') &&
            !normalized.startsWith('app/')
          )
        })
    )
  ).slice(0, 40)
  if (uniqueLogins.length === 0) {
    return []
  }
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
    console.warn(
      `getGitHubUsersByLogin skipped: GraphQL rate-limit budget exhausted (${uniqueLogins.length} logins unresolved)`
    )
    return []
  }
  const fields = uniqueLogins
    .map(
      (login, index) =>
        `u${index}: user(login: ${JSON.stringify(login)}) { login name avatarUrl(size: 48) }`
    )
    .join('\n')
  try {
    noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
    const { stdout } = await ghExecFileAsync(
      ['api', 'graphql', '-f', `query=query { ${fields} }`],
      ghOptions
    )
    return parseGitHubUsersResponse(stdout)
  } catch (error) {
    // gh exits nonzero when any aliased user(login:) returns NOT_FOUND (e.g. a bot login); keep resolved users.
    return parseGitHubUsersResponse(extractExecError(error).stdout)
  }
}

export async function getMentionParticipants(
  repoPath: string,
  item: Pick<
    GitHubWorkItem,
    'author' | 'number' | 'type' | 'reviewRequests' | 'latestReviews' | 'assignees'
  >,
  comments: PRComment[],
  participants: GitHubAssignableUser[],
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubAssignableUser[]> {
  const resolvedLogins = new Set(
    participants.filter((user) => user.avatarUrl).map((user) => user.login.toLowerCase())
  )
  const visibleLogins = [
    item.author ?? '',
    ...(item.reviewRequests ?? []).map((user) => user.login),
    ...(item.latestReviews ?? []).map((review) => review.login),
    ...(item.assignees ?? []).map((user) => user.login),
    ...comments.filter((comment) => !comment.isBot).map((comment) => comment.author)
  ]
  const graphQlUsers = await getGitHubUsersByLogin(
    repoPath,
    visibleLogins.filter((login) => !resolvedLogins.has(login.trim().toLowerCase())),
    repository,
    connectionId,
    localGitOptions
  )
  return mergeGitHubUsers([...participants, ...graphQlUsers])
}

export function enrichItemDisplayAvatars(
  item: Omit<GitHubWorkItem, 'repoId'>,
  knownUsers: GitHubAssignableUser[]
): Omit<GitHubWorkItem, 'repoId'> {
  const avatarByLogin = new Map<string, string>()
  for (const user of knownUsers) {
    if (user.login && user.avatarUrl) {
      avatarByLogin.set(user.login.toLowerCase(), user.avatarUrl)
    }
  }
  if (avatarByLogin.size === 0) {
    return item
  }
  const avatarFor = (login: string): string | undefined => avatarByLogin.get(login.toLowerCase())
  const resolvedAvatar = (login: string, existing?: string | null): string | undefined =>
    avatarFor(login) || existing || undefined
  const authorAvatarUrl = (item.author ? avatarFor(item.author) : undefined) || item.authorAvatarUrl
  return {
    ...item,
    ...(authorAvatarUrl ? { authorAvatarUrl } : {}),
    ...(item.reviewRequests
      ? {
          reviewRequests: item.reviewRequests.map((user) => ({
            ...user,
            avatarUrl: resolvedAvatar(user.login, user.avatarUrl) ?? ''
          }))
        }
      : {}),
    ...(item.latestReviews
      ? {
          latestReviews: item.latestReviews.map((review) => ({
            ...review,
            avatarUrl: resolvedAvatar(review.login, review.avatarUrl) ?? null
          }))
        }
      : {}),
    ...(item.assignees
      ? {
          assignees: item.assignees.map((user) => ({
            ...user,
            avatarUrl: resolvedAvatar(user.login, user.avatarUrl) ?? ''
          }))
        }
      : {})
  }
}
