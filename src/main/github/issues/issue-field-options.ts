import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import type { GitHubAssignableUser } from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import {
  normalizeGitHubLabelColor,
  type GitHubLabelEntry,
  type GitHubLabelListItem
} from '../../../shared/github/work-items/label-colors'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type {
  HostedReviewLabel,
  HostedReviewReviewerCandidates
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
import { acquire, release } from '../execution/github-operation-slots'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  isDeadlineAbortError,
  raceWithSignal
} from '../../git/command-runner/process-capture/abort-error'

export function buildRepositoryLabelsApiArgs(
  owner: string,
  repo: string,
  includeColors: boolean
): string[] {
  return [
    'api',
    '--paginate',
    `repos/${owner}/${repo}/labels?per_page=100`,
    '--jq',
    includeColors ? '.[] | {name, color}' : '.[].name'
  ]
}

export async function listLabels(
  repoPath: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  repositoryOverride?: GitHubOwnerRepo | null,
  expectedGhAccount?: GhAccountBinding | null,
  includeColors?: boolean
): Promise<GitHubLabelListItem[]> {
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
    const { stdout } = await ghExecFileAsync(
      buildRepositoryLabelsApiArgs(ownerRepo.owner, ownerRepo.repo, includeColors === true),
      ghOptions
    )
    if (includeColors) {
      return parseLabelColorNdjson(stdout)
    }
    return stdout
      .trim()
      .split('\n')
      .filter((l) => l.length > 0)
  } catch (error) {
    throw new Error('Failed to load labels', { cause: error })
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
    buildRepositoryLabelsApiArgs(ownerRepo.owner, ownerRepo.repo, true),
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

export function parseLabelColorNdjson(stdout: string): GitHubLabelEntry[] {
  const entries: GitHubLabelEntry[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'name' in parsed &&
        typeof parsed.name === 'string' &&
        parsed.name.length > 0
      ) {
        const color = normalizeGitHubLabelColor('color' in parsed ? parsed.color : undefined)
        entries.push(color ? { name: parsed.name, color } : { name: parsed.name })
      }
    } catch {
      // Skip malformed NDJSON lines defensively.
    }
  }
  return entries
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
    // REST pagination covers all assignees; jq emits NDJSON instead of concatenated page arrays.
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
          users.push({
            login: user.login,
            name: null,
            avatarUrl: user.avatar_url ?? ''
          })
        }
      } catch {
        // Skip malformed NDJSON lines defensively.
      }
    }
    return users
  } catch (error) {
    throw new Error('Failed to load assignees', { cause: error })
  } finally {
    release()
  }
}

// Picker choices: enough to search a large organization, bounded so one open can't walk forever.
const CANDIDATE_PAGES = 10
const TEAM_PAGES = 3
const CANDIDATE_PAGE_SIZE = 100
const MAX_USER_CANDIDATES = CANDIDATE_PAGES * CANDIDATE_PAGE_SIZE
const MAX_TEAM_CANDIDATES = TEAM_PAGES * CANDIDATE_PAGE_SIZE
const CHOICES_BUDGET_MS = 25_000

function choicesDeadlineError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  const error = new Error('Timed out loading repository reviewers.')
  error.name = 'AbortError'
  return error
}

/** Up to `maxPages` pages and `maxRows` rows of one REST list, one JSON value per row; throws rather than return junk. */
async function fetchBoundedRows(
  path: string,
  jq: string,
  maxPages: number,
  maxRows: number,
  deadline: { at: number; signal: AbortSignal },
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<unknown[]> {
  const rows: unknown[] = []
  // No page starts after the deadline or once the row cap is reached; each call's budget ends with it.
  for (let page = 1; page <= maxPages && rows.length < maxRows; page += 1) {
    const remainingMs = deadline.at - Date.now()
    if (deadline.signal.aborted || remainingMs <= 0) {
      if (page === 1) {
        throw choicesDeadlineError(deadline.signal)
      }
      break
    }
    let stdout: string
    try {
      // The signal also ends retries, backoff and queue waits, which a per-attempt timeout doesn't.
      ;({ stdout } = await ghExecFileAsync(
        ['api', `${path}?per_page=${CANDIDATE_PAGE_SIZE}&page=${page}`, '--jq', jq],
        { ...ghOptions, signal: deadline.signal, timeout: Math.max(1, remainingMs) }
      ))
    } catch (error) {
      if (page > 1 && isDeadlineAbortError(deadline.signal, deadline.at, error)) {
        break
      }
      throw error
    }
    const lines = stdout.split('\n').filter((line) => line.trim())
    const remainingRows = maxRows - rows.length
    for (const line of lines.slice(0, remainingRows)) {
      rows.push(JSON.parse(line))
    }
    if (lines.length < CANDIDATE_PAGE_SIZE) {
      break
    }
  }
  return rows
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
  // Finish inside the 30 s client timeout, covering host resolution, slot wait, and paging.
  const deadlineController = new AbortController()
  const deadline = { at: Date.now() + CHOICES_BUDGET_MS, signal: deadlineController.signal }
  const deadlineTimer = setTimeout(() => {
    deadlineController.abort(choicesDeadlineError(deadlineController.signal))
  }, CHOICES_BUDGET_MS)
  try {
    const { ownerRepo, ghOptions } = await raceWithSignal(
      resolveGitHubRepoExecution(repoPath, prRepo, connectionId, localGitOptions),
      deadline.signal,
      () => choicesDeadlineError(deadline.signal)
    )
    if (!ownerRepo) {
      throw new Error('Could not resolve the GitHub pull request repository.')
    }
    if (deadline.signal.aborted || Date.now() >= deadline.at) {
      deadlineController.abort(choicesDeadlineError(deadline.signal))
      throw choicesDeadlineError(deadline.signal)
    }
    const base = `repos/${ownerRepo.owner}/${ownerRepo.repo}`
    await acquire(deadline.signal)
    try {
      if (deadline.signal.aborted || Date.now() >= deadline.at) {
        deadlineController.abort(choicesDeadlineError(deadline.signal))
        throw choicesDeadlineError(deadline.signal)
      }
      const peoplePromise = fetchBoundedRows(
        `${base}/assignees`,
        '.[] | {login, avatar_url}',
        CANDIDATE_PAGES,
        MAX_USER_CANDIDATES,
        deadline,
        ghOptions
      )
      const teamsPromise = fetchBoundedRows(
        `${base}/teams`,
        '.[] | {slug}',
        TEAM_PAGES,
        MAX_TEAM_CANDIDATES,
        deadline,
        ghOptions
      ).catch(() => null)
      let people: unknown[]
      try {
        people = await peoplePromise
      } catch (error) {
        // Cancel and settle the sibling team read before releasing the shared operation slot.
        deadlineController.abort(error)
        await teamsPromise
        throw error
      }
      const teams = await teamsPromise
      const users = new Map<string, { login: string; avatarUrl: string }>()
      for (const row of people) {
        const login = row && typeof row === 'object' ? Reflect.get(row, 'login') : null
        const avatar = row && typeof row === 'object' ? Reflect.get(row, 'avatar_url') : null
        if (typeof login !== 'string' || !login) {
          throw new Error('Could not read the repository reviewers.')
        }
        users.set(login.toLowerCase(), {
          login,
          avatarUrl: typeof avatar === 'string' ? avatar : ''
        })
      }
      return {
        users: [...users.values()],
        teams:
          teams &&
          [
            ...new Set(
              teams.flatMap((row) => {
                // Each row is {slug}: gh prints bare strings unquoted, which isn't JSON.
                const slug = row && typeof row === 'object' ? Reflect.get(row, 'slug') : null
                return typeof slug === 'string' && slug ? [slug] : []
              })
            )
          ].map((slug) => ({ slug, combinedSlug: `${ownerRepo.owner}/${slug}` }))
      }
    } finally {
      release()
    }
  } finally {
    clearTimeout(deadlineTimer)
  }
}
