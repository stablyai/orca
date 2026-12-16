import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import type { GitHubAssignableUser } from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewReviewerCandidates
} from '../../../shared/rpc-contract/source-control/hosted-review-params'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
import { acquire, release } from '../execution/github-operation-slots'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'

export async function listLabels(
  repoPath: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  repositoryOverride?: GitHubOwnerRepo | null,
  expectedGhAccount?: GhAccountBinding | null
): Promise<string[]> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    repositoryOverride ??
      (async () =>
        (
          await resolveIssueGitHubApiRepositorySource(
            repoPath,
            preference,
            connectionId,
            localGitOptions
          )
        ).source),
    connectionId,
    localGitOptions,
    expectedGhAccount
  )
  if (!ownerRepo) {
    return []
  }
  await acquire()
  try {
    return (await fetchRepoLabels(ownerRepo, ghOptions)).map((label) => label.name)
  } catch {
    return []
  } finally {
    release()
  }
}

/** Every label in the repository, with colors; throws rather than return a partial list. */
async function fetchRepoLabels(
  ownerRepo: GitHubOwnerRepo,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<HostedReviewLabel[]> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      '--paginate',
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/labels?per_page=100`,
      '--jq',
      '.[] | {name, color}'
    ],
    ghOptions
  )
  return stdout
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const label: unknown = JSON.parse(line)
      const name = label && typeof label === 'object' ? Reflect.get(label, 'name') : null
      const color = label && typeof label === 'object' ? Reflect.get(label, 'color') : null
      if (typeof name !== 'string' || !name) {
        throw new Error('Could not read the repository labels.')
      }
      return { name, color: typeof color === 'string' ? color : '' }
    })
}

/** Label choices for one exact pull request's base repository. */
export async function readGitHubLabelCandidates(
  repoPath: string,
  prRepo: GitHubOwnerRepo,
  connectionId: string | null,
  localGitOptions?: LocalGitExecOptions
): Promise<HostedReviewLabel[]> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    throw new Error('Could not resolve the GitHub pull request repository.')
  }
  await acquire()
  try {
    return await fetchRepoLabels(ownerRepo, ghOptions)
  } finally {
    release()
  }
}

export async function listAssignableUsers(
  repoPath: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  repositoryOverride?: GitHubOwnerRepo | null,
  expectedGhAccount?: GhAccountBinding | null
): Promise<GitHubAssignableUser[]> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    repositoryOverride ??
      (async () =>
        (
          await resolveIssueGitHubApiRepositorySource(
            repoPath,
            preference,
            connectionId,
            localGitOptions
          )
        ).source),
    connectionId,
    localGitOptions,
    expectedGhAccount
  )
  if (!ownerRepo) {
    return []
  }
  await acquire()
  try {
    return await fetchAssignees(ownerRepo, ghOptions)
  } catch {
    return []
  } finally {
    release()
  }
}

/** Every assignable person; REST pagination with jq emits NDJSON instead of concatenated page arrays. */
async function fetchAssignees(
  ownerRepo: GitHubOwnerRepo,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<GitHubAssignableUser[]> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      '--paginate',
      `repos/${ownerRepo.owner}/${ownerRepo.repo}/assignees?per_page=100`,
      '--jq',
      '.[] | {login, avatar_url}'
    ],
    ghOptions
  )
  type RESTAssignee = { login?: string; avatar_url?: string | null }
  const users: GitHubAssignableUser[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    try {
      const user = JSON.parse(trimmed) as RESTAssignee
      if (user.login) {
        users.push({ login: user.login, name: null, avatarUrl: user.avatar_url ?? '' })
      }
    } catch {
      // Skip malformed NDJSON lines defensively.
    }
  }
  return users
}

/**
 * Reviewer choices for one exact pull request's base repository. Listing repository teams needs
 * access many members lack; then people and already-requested teams stay usable without the list.
 */
export async function readGitHubReviewerCandidates(
  repoPath: string,
  prRepo: GitHubOwnerRepo,
  connectionId: string | null,
  localGitOptions?: LocalGitExecOptions
): Promise<HostedReviewReviewerCandidates> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    throw new Error('Could not resolve the GitHub pull request repository.')
  }
  await acquire()
  try {
    const users = await fetchAssignees(ownerRepo, ghOptions)
    const teams = await ghExecFileAsync(
      [
        'api',
        '--paginate',
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/teams?per_page=100`,
        '--jq',
        '.[] | .slug'
      ],
      ghOptions
    ).then(
      ({ stdout }) =>
        stdout
          .split('\n')
          .map((slug) => slug.trim())
          .filter(Boolean)
          .map((slug) => ({ slug, combinedSlug: `${ownerRepo.owner}/${slug}` })),
      () => null
    )
    return { users: users.map(({ login, avatarUrl }) => ({ login, avatarUrl })), teams }
  } finally {
    release()
  }
}
