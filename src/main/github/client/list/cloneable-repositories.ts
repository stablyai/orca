import type {
  GitHubCloneableRepository,
  GitHubCloneableRepositoryListing,
  GitHubCloneableRepositoryQuery
} from '../../../../shared/github/repositories/github-cloneable-repository'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import { noteRateLimitSpend, rateLimitGuard } from '../../api/rate-limit'

const PAGE_SIZE = 100
const MAX_VIEWER_PAGES = 3
const SEARCH_RESULT_LIMIT = 30
const MAX_QUERY_LENGTH = 200

type RestRepository = Record<string, unknown>

const REPOSITORY_JQ = '{full_name, description, private, fork, pushed_at, clone_url, ssh_url}'

export async function listCloneableRepositories(
  request: GitHubCloneableRepositoryQuery | undefined
): Promise<GitHubCloneableRepositoryListing> {
  const query = request?.query?.trim().slice(0, MAX_QUERY_LENGTH) ?? ''
  const bucket = query ? 'search' : 'core'
  if (rateLimitGuard(bucket).blocked) {
    return { ok: false, reason: 'unavailable' }
  }
  await acquire()
  try {
    const useSsh = await prefersSshProtocol()
    const raw = query ? await searchRepositories(query) : await readViewerRepositories()
    return { ok: true, repositories: raw.flatMap((repo) => toCloneable(repo, useSsh)) }
  } catch {
    return { ok: false, reason: 'unavailable' }
  } finally {
    release()
  }
}

async function readViewerRepositories(): Promise<RestRepository[]> {
  const repositories: RestRepository[] = []
  for (let page = 1; page <= MAX_VIEWER_PAGES; page++) {
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        `user/repos?per_page=${PAGE_SIZE}&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`,
        '--jq',
        `[.[] | ${REPOSITORY_JQ}]`
      ],
      { encoding: 'utf-8' }
    )
    noteRateLimitSpend('core', 1)
    const pageItems = parseRepositoryArray(stdout)
    repositories.push(...pageItems)
    if (pageItems.length < PAGE_SIZE) {
      break
    }
  }
  return repositories
}

async function searchRepositories(query: string): Promise<RestRepository[]> {
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      '-X',
      'GET',
      'search/repositories',
      '-f',
      `q=${query}`,
      '-f',
      `per_page=${SEARCH_RESULT_LIMIT}`,
      '--jq',
      `[.items[] | ${REPOSITORY_JQ}]`
    ],
    { encoding: 'utf-8' }
  )
  noteRateLimitSpend('search', 1)
  return parseRepositoryArray(stdout)
}

function parseRepositoryArray(stdout: string): RestRepository[] {
  const parsed: unknown = JSON.parse(stdout)
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected GitHub repository listing')
  }
  return parsed.filter((item): item is RestRepository => typeof item === 'object' && item !== null)
}

function stringField(repo: RestRepository, key: string): string | null {
  const value = repo[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

// Honor the user's `gh config set git_protocol ssh` so private clones use their SSH keys.
async function prefersSshProtocol(): Promise<boolean> {
  try {
    const { stdout } = await ghExecFileAsync(
      ['config', 'get', 'git_protocol', '--host', 'github.com'],
      { encoding: 'utf-8' }
    )
    return stdout.trim() === 'ssh'
  } catch {
    return false
  }
}

function toCloneable(repo: RestRepository, useSsh: boolean): GitHubCloneableRepository[] {
  const fullName = stringField(repo, 'full_name')
  const cloneUrl = (useSsh ? stringField(repo, 'ssh_url') : null) ?? stringField(repo, 'clone_url')
  if (!fullName || !cloneUrl) {
    return []
  }
  return [
    {
      fullName,
      description: stringField(repo, 'description'),
      isPrivate: repo.private === true,
      isFork: repo.fork === true,
      pushedAt: stringField(repo, 'pushed_at'),
      cloneUrl
    }
  ]
}
