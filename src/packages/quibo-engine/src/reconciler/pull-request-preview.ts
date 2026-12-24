import { z } from 'zod'
import type { PullRequestReview } from '../contracts'
import { cleanReport } from '../dispatcher/stop-report'
import { plainHttpsUrl } from '../tickets/ticket-facts'

export const QUOTED_CHARS = 2_000
export const MAX_QUOTED = 10
const MAX_THREAD_PAGES = 10

const THREADS = `reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id isResolved path comments(first: 1) { nodes { body author { login __typename } } } }
      }`
const MORE_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${THREADS} } }
}`
const DETAILS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${THREADS}
      commits(last: 1) {
        nodes {
          commit {
            deployments(last: 20) {
              nodes { environment latestStatus { state environmentUrl } }
            }
          }
        }
      }
    }
  }
}`
const deploymentSchema = z.object({
  environment: z.string().nullish(),
  latestStatus: z.object({ state: z.string(), environmentUrl: z.string().nullish() }).nullish()
})
const deployed = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({ deployments: z.object({ nodes: z.array(deploymentSchema) }) })
            })
          )
        })
      })
    })
  })
})

const threaded = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
          nodes: z.array(
            z.object({
              id: z.string().optional(),
              isResolved: z.boolean(),
              path: z.string().nullish(),
              comments: z.object({
                nodes: z.array(
                  z.object({
                    body: z.string(),
                    author: z
                      .object({ login: z.string(), __typename: z.string().optional() })
                      .nullish()
                  })
                )
              })
            })
          )
        })
      })
    })
  })
})

/** The newest live deployment of the last commit, oldest first in GitHub's answer. */
function previewIn(answer: unknown): string | null {
  const urls = deployed
    .parse(answer)
    .data.repository.pullRequest.commits.nodes.flatMap(({ commit }) => commit.deployments.nodes)
    .filter(
      ({ environment, latestStatus }) =>
        latestStatus?.state === 'SUCCESS' && !/^prod/i.test(environment ?? '')
    )
    .flatMap(({ latestStatus }) => plainHttpsUrl(latestStatus?.environmentUrl) ?? [])
  return urls.at(-1) ?? null
}

/** Null unless every thread was read: one that was missed could be open. */
async function openThreads(
  answer: unknown,
  more: (after: string) => Promise<unknown>
): Promise<PullRequestReview['threads']> {
  const threads: NonNullable<PullRequestReview['threads']> = { open: 0, first: [] }
  let page = answer
  for (let read = 1; read <= MAX_THREAD_PAGES; read += 1) {
    const { nodes, pageInfo } = threaded.parse(page).data.repository.pullRequest.reviewThreads
    for (const { id, path, comments } of nodes.filter(({ isResolved }) => !isResolved)) {
      threads.open += 1
      if (threads.first.length < MAX_QUOTED) {
        const [comment] = comments.nodes
        threads.first.push({
          ...(id ? { id, bot: comment?.author?.__typename === 'Bot' } : {}),
          author: comment?.author?.login ?? '',
          path: cleanReport(path ?? '', QUOTED_CHARS),
          body: cleanReport(comment?.body ?? '', QUOTED_CHARS)
        })
      }
    }
    if (!pageInfo.hasNextPage) {
      return threads
    }
    if (!pageInfo.endCursor) {
      return null
    }
    page = await more(pageInfo.endCursor)
  }
  return null
}

/** The preview and the review threads, in one call. What GitHub did not say is left out or null. */
export async function readPullRequestDetails(
  gh: (args: string[]) => Promise<unknown>,
  slug: string,
  number: number
): Promise<{ previewUrl?: string | null; threads: PullRequestReview['threads'] }> {
  const [owner, name] = slug.split('/')
  const ask = (query: string, after?: string) =>
    gh([
      'api',
      'graphql',
      '-f',
      `query=${query}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `number=${number}`,
      ...(after ? ['-f', `after=${after}`] : [])
    ])
  try {
    const answer = await ask(DETAILS_QUERY)
    const threads = await openThreads(answer, (after) => ask(MORE_THREADS_QUERY, after)).catch(
      (): null => null
    )
    try {
      return { previewUrl: previewIn(answer), threads }
    } catch {
      return { threads }
    }
  } catch {
    return { threads: null }
  }
}
