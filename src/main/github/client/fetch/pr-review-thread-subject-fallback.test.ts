import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { keepKnownReviewThreads } from '../../../../shared/github/comments/keep-known-review-threads'
import { getPRComments } from './get-pr-comments'

const repository = vi.hoisted(() => ({ host: 'ghes.example.com' }))

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: repository.host },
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

it('keeps the whole-file subject when an Enterprise schema only lacks hidden reviews', async () => {
  repository.host = 'ghes-311.example.com'
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockReset().mockImplementation(async (args) => {
    if (args.some((arg) => arg.includes('isMinimized'))) {
      throw Object.assign(new Error('gh: GraphQL error'), {
        stdout: JSON.stringify({
          errors: [
            { message: "Field 'isMinimized' doesn't exist on type 'PullRequestReview'" },
            { message: "Field 'minimizedReason' doesn't exist on type 'PullRequestReview'" }
          ]
        }),
        stderr: ''
      })
    }
    const page = threadsPage(1, null)
    return args.some((arg) => arg.includes('subjectType'))
      ? { ...page, stdout: page.stdout.replace('"line":7', '"subjectType":"FILE","line":1') }
      : page
  })

  const [comment] = (await getPRComments('/repo', 2)) ?? []
  expect(comment).toMatchObject({ id: 1, threadId: 'thread-1' })
  expect(comment?.line).toBeUndefined()
  expect(gh).toHaveBeenCalledTimes(2)
})

it('never reports a review comment as gone when GitHub does not answer', async () => {
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockReset().mockImplementation(async () => threadsPage(1, null))
  const loaded = await getPRComments('/repo', 3)
  const thread = { id: 1, threadId: 'thread-1', isResolved: false, path: 'src/a.ts', line: 7 }
  expect(loaded).toMatchObject([thread])

  const badGateway = Object.assign(new Error('gh: HTTP 502'), { stdout: '', stderr: 'HTTP 502' })
  gh.mockImplementation(async (args) => {
    if (args.includes('graphql')) {
      throw badGateway
    }
    const row = {
      id: 1,
      user: null,
      body: 'Rename this, please',
      created_at: '2026-01-01T00:00:00Z',
      html_url: 'https://ghes.example.com/acme/widgets/pull/3#discussion_r1',
      path: 'src/a.ts',
      line: 7
    }
    const isReviewComments = args.some((arg) => arg.includes('pulls/3/comments'))
    return { stdout: JSON.stringify(isReviewComments ? [row] : []), stderr: '' }
  })
  const reread = await getPRComments('/repo', 3)
  expect(reread).toMatchObject([{ id: 1, path: 'src/a.ts', line: 7 }])
  expect(keepKnownReviewThreads(reread, loaded)).toMatchObject([
    { ...thread, body: 'Rename this, please' }
  ])

  gh.mockRejectedValue(badGateway)
  await expect(getPRComments('/repo', 3)).rejects.toThrow('GitHub conversation could not be read')
})
