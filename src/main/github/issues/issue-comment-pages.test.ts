import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getIssueBodyAndComments, getIssueDetailsViaGraphQL } from './issue-work-item-details'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))

const repository = { owner: 'acme', repo: 'app', host: 'github.com' }
const everyId = Array.from({ length: 250 }, (_, index) => index + 1)

/** A fake GitHub serving 250 comments, oldest first, 100 per page. */
function serveComments(options: { failFromPage?: number; bodyBytes?: number } = {}): void {
  const body = 'x'.repeat(options.bodyBytes ?? 0)
  const pageOf = (page: number) => {
    if (options.failFromPage && page >= options.failFromPage) {
      throw new Error('connection reset')
    }
    return everyId.slice((page - 1) * 100, page * 100)
  }
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('graphql')) {
      const cursor = args.find((arg) => arg.startsWith('cursor='))?.slice('cursor='.length)
      const page = Number(cursor ?? 0) + 1
      const comments = {
        pageInfo: { hasNextPage: page < 3, endCursor: String(page) },
        nodes: pageOf(page).map((id) => ({ id: `IC_${id}`, databaseId: id, body }))
      }
      const issue = cursor ? { comments } : { body: 'Body', comments }
      return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
    }
    const endpoint = args.at(-1) ?? ''
    if (endpoint.includes('/comments')) {
      const comments = pageOf(Number(/&page=(\d+)/.exec(endpoint)?.[1] ?? 1))
      return { stdout: JSON.stringify(comments.map((id) => ({ id, body }))), stderr: '' }
    }
    return {
      stdout: endpoint.endsWith('/issues/7') ? '{"body":"Body","comments":250}' : '',
      stderr: ''
    }
  })
}

const openViaGraphQL = async (fresh = false) =>
  (await getIssueDetailsViaGraphQL('/repo', 7, repository, null, {}, false, fresh))?.comments.map(
    (comment) => comment.id
  )
const openViaRest = async (fresh = false) =>
  (await getIssueBodyAndComments('/repo', 7, repository, null, {}, fresh)).comments.map(
    (comment) => comment.id
  )

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

it.each([
  ['GraphQL', openViaGraphQL],
  ['REST', openViaRest]
])('reads every comment over %s when an issue is opened', async (_source, open) => {
  serveComments()
  await expect(open()).resolves.toEqual(everyId)
})

it.each([
  ['GraphQL', openViaGraphQL],
  ['REST', openViaRest]
])('keeps the %s pages read before one that fails', async (_source, open) => {
  serveComments({ failFromPage: 3 })
  await expect(open()).resolves.toEqual(everyId.slice(0, 200))
})

it.each([
  ['GraphQL', openViaGraphQL],
  ['REST', openViaRest]
])('opens over %s with the pages a paired client can receive', async (_source, open) => {
  serveComments({ bodyBytes: 20_000 })
  await expect(open()).resolves.toEqual(everyId.slice(0, 100))
  await expect(open(true)).resolves.toEqual(everyId)
})

it('never refreshes an issue to a short thread', async () => {
  serveComments({ failFromPage: 3 })
  await expect(openViaGraphQL(true)).resolves.toBeUndefined()
  await expect(openViaRest(true)).rejects.toThrow('connection reset')
})
