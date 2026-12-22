import { z } from 'zod'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  addIssueCommentBySlug,
  updateIssueCommentBySlug
} from '../../github/project-view/issue-comment-mutations'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  parseQuiboPullRequestUrl,
  type QuiboPostDiagramsResult,
  type QuiboTicketDiagrams
} from '../../../shared/quibo/ticket-changes'
import {
  changeDiagramsComment,
  QUIBO_DIAGRAMS_COMMENT_MARKER
} from '../../../shared/quibo/ticket-diagrams'

const GH_TIMEOUT_MS = 30_000
const OwnComment = lazyZodSchema(() => z.object({ id: z.number(), url: z.string() }))

async function ghText(args: string[]): Promise<string> {
  const { stdout } = await ghExecFileAsync(['api', ...args], {
    encoding: 'utf-8',
    host: 'github.com',
    idempotent: true,
    timeout: GH_TIMEOUT_MS
  })
  return stdout.trim()
}

/** Only a comment this account wrote: anyone can paste the marker into theirs. */
async function findOwnComment(issue: string): Promise<{ id: number; url: string } | null> {
  const login = await ghText(['user', '--jq', '.login'])
  const lines = await ghText([
    `${issue}/comments?per_page=100`,
    '--paginate',
    '--jq',
    `.[] | select(.user.login == ${JSON.stringify(login)}) | select(.body | startswith(${JSON.stringify(QUIBO_DIAGRAMS_COMMENT_MARKER)})) | {id, url: .html_url}`
  ])
  const first = lines.split('\n')[0]
  return first ? OwnComment.parse(JSON.parse(first)) : null
}

async function post(
  prUrl: string,
  diagrams: QuiboTicketDiagrams
): Promise<QuiboPostDiagramsResult> {
  const pull = parseQuiboPullRequestUrl(prUrl)
  if (!pull) {
    return { ok: false, error: 'Diagrams can only be posted to a pull request on github.com.' }
  }
  const { owner, repo, number } = pull
  const body = changeDiagramsComment(diagrams)
  const existing = await findOwnComment(`repos/${owner}/${repo}/issues/${number}`)
  if (existing) {
    const updated = await updateIssueCommentBySlug({ owner, repo, commentId: existing.id, body })
    return updated.ok
      ? { ok: true, url: existing.url, updated: true }
      : { ok: false, error: updated.error.message }
  }
  const added = await addIssueCommentBySlug({ owner, repo, number, body })
  return added.ok
    ? { ok: true, url: added.comment.url, updated: false }
    : { ok: false, error: added.error.message }
}

const posting = new Map<string, Promise<QuiboPostDiagramsResult>>()

/** A second click while one is on its way joins it, so a pull request never gets two comments. */
export function postDiagramsComment(
  prUrl: string,
  diagrams: QuiboTicketDiagrams
): Promise<QuiboPostDiagramsResult> {
  const pending = posting.get(prUrl)
  if (pending) {
    return pending
  }
  const request = post(prUrl, diagrams)
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error)
    }))
    .finally(() => posting.delete(prUrl))
  posting.set(prUrl, request)
  return request
}
