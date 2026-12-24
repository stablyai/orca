import type { EngineContext } from '../contracts'
import { execProcess } from '../runner/orca/orca-cli'
import { githubSlug } from './github'

/** The ticket's own pull request. */
type Pull = { ticketId: string; repo: string; branch: string; number: number }

/** What the engine writes on a pull request. False when GitHub did not take it. */
export type ReviewerMessages = {
  comment: (pull: Pull, body: string) => Promise<boolean>
  /** Replies in a review thread that `author`, a bot, opened, and resolves it. */
  answerThread: (
    pull: Pull,
    thread: { id: string; author: string },
    body: string
  ) => Promise<boolean>
}

// One call, so a thread cannot get its reply twice because only resolving it failed.
const ANSWER = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id } }
  resolveReviewThread(input: {threadId: $thread}) { thread { isResolved } }
}`

export function createReviewerMessages(
  context: Pick<EngineContext, 'broker'>,
  remote = 'origin',
  exec = execProcess
): ReviewerMessages {
  async function gh(args: string[]): Promise<boolean> {
    return (await exec('gh', args)).code === 0
  }
  async function slugOf(repo: string): Promise<string | null> {
    const url = await exec('git', ['-C', repo, 'remote', 'get-url', remote])
    return githubSlug(repo) ?? (url.code === 0 ? githubSlug(url.stdout) : null)
  }
  const scopeOf = ({ ticketId, repo, branch }: Pull) => ({
    who: `reviewer:${ticketId}`,
    repository: repo,
    workspacePath: null,
    branch
  })
  return {
    async comment(pull, body) {
      if (await context.broker.isOn()) {
        return (await context.broker.run(scopeOf(pull), { kind: 'pr-comment', body })).ok
      }
      const slug = await slugOf(pull.repo)
      return (
        slug !== null && gh(['pr', 'comment', String(pull.number), '-R', slug, `--body=${body}`])
      )
    },
    async answerThread(pull, { id, author }, body) {
      if (await context.broker.isOn()) {
        const operation = { kind: 'thread-answer' as const, thread: id, author, body }
        return (await context.broker.run(scopeOf(pull), operation)).ok
      }
      const values = [`query=${ANSWER}`, `thread=${id}`, `body=${body}`]
      return gh(['api', 'graphql', ...values.flatMap((value) => ['-f', value])])
    }
  }
}
