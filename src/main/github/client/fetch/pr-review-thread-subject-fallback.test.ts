import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { getPRComments } from './get-pr-comments'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'ghes.example.com' },
    ghOptions: {}
  })
}))

const emptyPage = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }

function threadsPage(databaseId: number, endCursor: string | null) {
  const comment = {
    id: `comment-${databaseId}`,
    databaseId,
    author: null,
    body: 'Rename this',
    createdAt: '2026-01-01T00:00:00Z',
    url: `https://ghes.example.com/acme/widgets/pull/1#discussion_r${databaseId}`,
    path: 'src/a.ts'
  }
  const thread = {
    id: `thread-${databaseId}`,
    isResolved: false,
    line: 7,
    startLine: null,
    originalLine: 7,
    originalStartLine: null,
    diffSide: 'RIGHT',
    startDiffSide: null,
    comments: { ...emptyPage, nodes: [comment] }
  }
  const reviewThreads = {
    nodes: [thread],
    pageInfo: { hasNextPage: endCursor !== null, endCursor }
  }
  return {
    stdout: JSON.stringify({
      data: {
        repository: { pullRequest: { comments: emptyPage, reviews: emptyPage, reviewThreads } }
      }
    }),
    stderr: ''
  }
}

it('keeps every review thread when an Enterprise schema has no subjectType', async () => {
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockImplementation(async (args) => {
    if (args.some((arg) => /subjectType|isMinimized/.test(arg))) {
      throw Object.assign(new Error('gh: GraphQL error'), {
        stdout: JSON.stringify({
          errors: [
            { message: "Field 'subjectType' doesn't exist on type 'PullRequestReviewThread'" },
            { message: "Field 'isMinimized' doesn't exist on type 'PullRequestReview'" }
          ]
        }),
        stderr: ''
      })
    }
    return args.includes('cursor=next') ? threadsPage(2, null) : threadsPage(1, 'next')
  })
  const threads = [
    { id: 1, threadId: 'thread-1', path: 'src/a.ts', line: 7 },
    { id: 2, threadId: 'thread-2', path: 'src/a.ts', line: 7 }
  ]

  expect(await getPRComments('/repo', 1)).toMatchObject(threads)
  expect(gh).toHaveBeenCalledTimes(3)

  // The host is remembered, so later reads do not send the rejected query again.
  expect(await getPRComments('/repo', 1)).toMatchObject(threads)
  expect(gh).toHaveBeenCalledTimes(5)
})
