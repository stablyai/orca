import type { PRComment } from '../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../shared/remote-runtime/remote-runtime-memory-limits'
import {
  ghExecFileAsync,
  type GhExecOptions
} from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import { viewerAuthorship } from '../../source-control/comment-viewer-authorship'
import { GITHUB_BODY_MEDIA_TYPE, githubBodyImageUrls } from '../attachments/body-image-urls'

const PAGE_SIZE = 100

/** Phones and paired clients refuse a larger reply; 1 MiB stays free for the issue body, timeline and people. */
const OPEN_COMMENTS_MAX_BYTES = REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - 1024 * 1024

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

/** Collects comments page by page; `add` returns false once an opened issue has no room for more. */
export function collectIssueComments(fresh: boolean) {
  const comments = new Map<number, PRComment>()
  let bytes = 0
  return {
    comments,
    add(page: PRComment[]): boolean {
      const hasRoom =
        fresh ||
        page.every((comment) => {
          bytes += Buffer.byteLength(JSON.stringify(comment))
          return bytes <= OPEN_COMMENTS_MAX_BYTES
        })
      if (hasRoom || comments.size === 0) {
        for (const comment of page) {
          comments.set(comment.id, comment)
        }
      }
      return hasRoom
    }
  }
}

/** Opening keeps the pages read before a failed, late or oversized one; a refresh is complete or fails. */
export async function readRestIssueComments(
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GhExecOptions,
  issueRead: Promise<{ comments?: number } | null>,
  viewerLoginRead: Promise<string | null>,
  fresh: boolean
): Promise<PRComment[]> {
  const laterOptions = laterCommentPageOptions(ghOptions, fresh)
  const endpoint = `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}/comments?per_page=${PAGE_SIZE}`
  const { comments, add } = collectIssueComments(fresh)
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
      const viewerLogin = await viewerLoginRead
      const hasRoom = add(
        await Promise.all(
          rows.map(async (comment): Promise<PRComment> => ({
            id: comment.id,
            author: comment.user?.login ?? 'ghost',
            authorAvatarUrl: comment.user?.avatar_url ?? '',
            body: comment.body ?? '',
            bodyImageUrls: await githubBodyImageUrls(comment.body, comment.body_html),
            createdAt: comment.created_at,
            url: comment.html_url,
            isBot: comment.user?.type === 'Bot',
            ...viewerAuthorship(comment.user?.login, viewerLogin)
          }))
        )
      )
      if (
        !hasRoom ||
        rows.length < PAGE_SIZE ||
        comments.size >= ((await issueRead)?.comments ?? Infinity)
      ) {
        return [...comments.values()]
      }
    } catch (error) {
      if (fresh || page === 1) {
        throw error
      }
      return [...comments.values()]
    }
  }
}
