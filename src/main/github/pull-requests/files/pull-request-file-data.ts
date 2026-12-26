import { GITHUB_BODY_MEDIA_TYPE, githubBodyImageUrls } from '../../attachments/body-image-urls'
import type { GitHubPRFile } from '../../../../shared/github/pull-requests/pull-request-types'
import { MAX_LISTED_PR_FILES } from '../../../../shared/github/pull-requests/pull-request-file-total'
import type { PRFileViewedStatesResult } from './pull-request-detail-context'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'

import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { getPRReviewCommentLineNumbersFromPatch } from './pr-review-comment-lines'
import { revalidateGitHubRestJson } from '../../api/github-rest-revalidation'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'

type RESTPRFile = {
  filename: string
  previous_filename?: string
  status: string
  additions: number
  deletions: number
  patch?: string
}

function mapFileStatus(raw: string): GitHubPRFile['status'] {
  switch (raw) {
    case 'added':
      return 'added'
    case 'removed':
      return 'removed'
    case 'modified':
      return 'modified'
    case 'renamed':
      return 'renamed'
    case 'copied':
      return 'copied'
    case 'changed':
      return 'changed'
    case 'unchanged':
      return 'unchanged'
    default:
      return 'modified'
  }
}

export type PRDetailMetadata = {
  body: string
  bodyUnavailable?: boolean
  bodyImageUrls?: Record<string, string>
  headSha?: string
  baseSha?: string
}

export async function getPRMetadata(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<PRDetailMetadata> {
  if (!repository) {
    return { body: '', bodyUnavailable: true }
  }
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  if (repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
    return { body: '', bodyUnavailable: true }
  }
  try {
    noteRepositoryRateLimitSpend(repository, 'core', 1, ghOptions)
    const { stdout } = await ghExecFileAsync(
      [
        'api',
        '-H',
        GITHUB_BODY_MEDIA_TYPE,
        `repos/${repository.owner}/${repository.repo}/pulls/${prNumber}`
      ],
      ghOptions
    )
    const data: {
      body?: string | null
      body_html?: unknown
      head?: { sha?: string }
      base?: { sha?: string }
    } = JSON.parse(stdout)
    const metadata = {
      body: data.body ?? '',
      bodyImageUrls: await githubBodyImageUrls(data.body, data.body_html),
      ...(data.head?.sha ? { headSha: data.head.sha } : {}),
      ...(data.base?.sha ? { baseSha: data.base.sha } : {})
    }
    return metadata
  } catch {
    return { body: '', bodyUnavailable: true }
  }
}

// null means unavailable; [] means a successfully fetched empty PR.
export async function getPRFiles(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { noCache?: boolean } = {}
): Promise<GitHubPRFile[] | null> {
  if (!repository) {
    return null
  }
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  try {
    const data: RESTPRFile[] = []
    for (let page = 1; data.length < MAX_LISTED_PR_FILES; page += 1) {
      if (repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
        return null
      }
      const pageSuffix = page === 1 ? '' : `&page=${page}`
      const endpoint = `repos/${repository.owner}/${repository.repo}/pulls/${prNumber}/files?per_page=100${pageSuffix}`
      let stdout: string
      if (options.noCache) {
        stdout = await revalidateGitHubRestJson(repository, endpoint, ghOptions)
      } else {
        noteRepositoryRateLimitSpend(repository, 'core', 1, ghOptions)
        stdout = (await ghExecFileAsync(['api', '--cache', '60s', endpoint], ghOptions)).stdout
      }
      const pageData: RESTPRFile[] = JSON.parse(stdout)
      data.push(...pageData.slice(0, MAX_LISTED_PR_FILES - data.length))
      if (pageData.length < 100) {
        break
      }
    }
    return data.map((file) => ({
      path: file.filename,
      oldPath: file.previous_filename,
      status: mapFileStatus(file.status),
      additions: file.additions,
      deletions: file.deletions,
      // GitHub also omits the patch of large text files; reading the contents detects real binaries.
      isBinary: false,
      reviewCommentLineNumbers: getPRReviewCommentLineNumbersFromPatch(file.patch)
    }))
  } catch {
    return null
  }
}

export function mergePRFileViewedStates(
  files: GitHubPRFile[],
  viewedStates: PRFileViewedStatesResult | null
): GitHubPRFile[] {
  if (!viewedStates) {
    return files
  }
  return files.map((file) => ({
    ...file,
    // REST reports 0/0 for files past its total diff limit; GraphQL still counts them.
    ...(file.additions + file.deletions === 0 ? viewedStates.lineCounts.get(file.path) : {}),
    viewerViewedState: viewedStates.viewedStates.get(file.path) ?? 'UNVIEWED'
  }))
}
