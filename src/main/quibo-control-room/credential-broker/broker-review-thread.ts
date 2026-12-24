import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ChildResult } from './broker-process'
import { BrokerRefusal } from './broker-request'

const FIND = `query($thread: ID!) {
  node(id: $thread) {
    ... on PullRequestReviewThread {
      pullRequest { number repository { nameWithOwner } }
      comments(first: 1) { nodes { author { login __typename } } }
    }
  }
}`
// One call, so a thread cannot get its reply twice because only resolving it failed.
const ANSWER = `mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id } }
  resolveReviewThread(input: {threadId: $thread}) { thread { isResolved } }
}`
const FoundSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      node: z.object({
        pullRequest: z.object({
          number: z.number(),
          repository: z.object({ nameWithOwner: z.string() })
        }),
        comments: z.object({
          nodes: z.array(
            z.object({ author: z.object({ login: z.string(), __typename: z.string() }).nullable() })
          )
        })
      })
    })
  })
)

/** Only in this pull request, and only in a thread that this bot opened: a person closes their own. */
export async function answerThread(
  gh: (args: string[], input: string) => Promise<ChildResult>,
  { slug, number }: { slug: string; number: number },
  { thread, author, body }: { thread: string; author: string; body: string }
): Promise<ChildResult> {
  const ask = (query: string, variables: Record<string, string>) =>
    gh(['api', 'graphql', '--input=-'], JSON.stringify({ query, variables }))
  const found = await ask(FIND, { thread })
  if (found.code !== 0) {
    return found
  }
  const parsed = FoundSchema.safeParse(JSON.parse(found.stdout)).data?.data.node
  const opener = parsed?.comments.nodes[0]?.author
  const isTheirs =
    parsed?.pullRequest.number === number &&
    parsed.pullRequest.repository.nameWithOwner.toLowerCase() === slug.toLowerCase() &&
    opener?.__typename === 'Bot' &&
    opener.login === author
  if (!isTheirs) {
    throw new BrokerRefusal('Quibo only answers threads that a review bot opened here.')
  }
  return ask(ANSWER, { thread, body })
}
