import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import {
  ghExecFileAsync,
  type GhExecOptions
} from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import { GITHUB_BODY_MEDIA_TYPE } from '../attachments/body-image-urls'

const PAGE_SIZE = 100

type RestIssueComment = {
  id: number
  user: { login: string; avatar_url: string; type?: string } | null
  body: string
  body_html?: unknown
  created_at: string
  html_url: string
}

/** Phones and paired clients give up on the whole read after 30 s, so opening stops asking for pages well before. */
export function laterCommentPageOptions<T extends GhExecOptions>(ghOptions: T, fresh: boolean) {
  return fresh ? ghOptions : { ...ghOptions, signal: AbortSignal.timeout(15_000) }
}

/** Opening keeps the pages read before a failed or late one; a refresh is complete or fails. */
export async function readRestIssueComments(
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GhExecOptions,
  issueRead: Promise<{ comments?: number } | null>,
  fresh: boolean
): Promise<RestIssueComment[]> {
  const laterOptions = laterCommentPageOptions(ghOptions, fresh)
  const endpoint = `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}/comments?per_page=${PAGE_SIZE}`
  const comments: RestIssueComment[] = []
  for (let page = 1; ; page += 1) {
    try {
      if (page > 1) {
        if (repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
          throw new Error('GitHub comments unavailable')
        }
        noteRepositoryRateLimitSpend(repository, 'core', 1, ghOptions)
      }
      const { stdout } = await ghExecFileAsync(
        ['api', '-H', GITHUB_BODY_MEDIA_TYPE, page === 1 ? endpoint : `${endpoint}&page=${page}`],
        page === 1 ? ghOptions : laterOptions
      )
      const rows: RestIssueComment[] = JSON.parse(stdout)
      comments.push(...rows)
      if (rows.length < PAGE_SIZE || comments.length >= ((await issueRead)?.comments ?? Infinity)) {
        return comments
      }
    } catch (error) {
      if (fresh || page === 1) {
        throw error
      }
      return comments
    }
  }
}
