import { expect, it } from 'vitest'
import { readPRReviewObservations, type PRReviewObservation } from './pr-review-observations'

const postedAt = '2026-01-02T00:00:00Z'

function post(id: string) {
  return {
    id,
    url: `https://github.com/example/orca/pull/12#${id}`,
    postedAt,
    viewerDidAuthor: false,
    author: { __typename: 'Bot', login: 'review-bot' }
  }
}

function page<T>(nodes: T[], endCursor: string | null = null) {
  return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } }
}

async function collectObservations(read: Parameters<typeof readPRReviewObservations>[0]) {
  const posts: PRReviewObservation[] = []
  await readPRReviewObservations(read, async (page) => {
    posts.push(...page)
  })
  return posts
}

it('observes published bot posts including paginated replies in unresolved threads', async () => {
  const posts = await collectObservations(async (_query, variables) => {
    if (variables?.threadId === 'open-thread') {
      return JSON.stringify({
        data: {
          node: {
            id: 'open-thread',
            isResolved: false,
            comments: page([post('inline-root'), post('inline-reply')])
          }
        }
      })
    }
    return JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            comments: page([
              post('comment'),
              { ...post('self'), viewerDidAuthor: true },
              { ...post('human'), author: { __typename: 'User', login: 'human' } }
            ]),
            reviews: page([post('review'), { ...post('draft'), postedAt: null }]),
            reviewThreads: page([
              {
                id: 'open-thread',
                isResolved: false,
                comments: page([post('inline-root')], 'page-2')
              },
              { id: 'resolved-thread', isResolved: true, comments: page([post('resolved')]) }
            ])
          }
        }
      }
    })
  })
  expect(posts.map(({ kind, id }) => [kind, id])).toEqual([
    ['comment', 'comment'],
    ['review', 'review'],
    ['inline comment', 'inline-root'],
    ['inline comment', 'inline-reply']
  ])
})

it('preserves eligible posts when GitHub returns partial GraphQL data on a failed page', async () => {
  const pageOne = JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          comments: page([post('first-page')], 'older'),
          reviews: page([]),
          reviewThreads: page([
            {
              id: 'failed-thread',
              isResolved: false,
              comments: { ...page([]), nodes: null }
            },
            { id: 'open-thread', isResolved: false, comments: page([post('inline')], 'replies') }
          ])
        }
      }
    }
  })
  const accepted: string[] = []
  const read = async (_query: string, variables?: Record<string, string>) => {
    if (variables?.cursor === 'older') {
      throw Object.assign(new Error('gh exited with GraphQL errors'), {
        stdout: JSON.stringify({
          data: { repository: { pullRequest: { comments: page([post('partial-page')]) } } },
          errors: [{ message: 'A requested field could not be resolved' }]
        })
      })
    }
    if (variables?.cursor === 'replies') {
      throw new Error('page unavailable')
    }
    return pageOne
  }
  await expect(
    readPRReviewObservations(read, async (posts) => {
      accepted.push(...posts.map(({ id }) => id))
    })
  ).rejects.toBeInstanceOf(Error)
  expect(accepted).toEqual(['first-page', 'partial-page', 'inline'])
})
