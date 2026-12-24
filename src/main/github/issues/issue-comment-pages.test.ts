import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getIssueBodyAndComments, getIssueDetailsViaGraphQL } from './issue-work-item-details'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))

const repository = { owner: 'acme', repo: 'app', host: 'github.com' }
const everyId = Array.from({ length: 250 }, (_, index) => index + 1)

/** A fake GitHub serving 250 comments, oldest first, 100 per page. */
function serveComments(options: { failAtCursor?: string } = {}): void {
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('graphql')) {
      const cursor = args.find((arg) => arg.startsWith('cursor='))?.slice('cursor='.length)
      if (cursor && cursor === options.failAtCursor) {
        throw new Error('connection reset')
      }
      const end = Number(cursor ?? 0) + 100
      const comments = {
        pageInfo: { hasNextPage: end < everyId.length, endCursor: String(end) },
        nodes: everyId.slice(end - 100, end).map((id) => ({ id: `IC_${id}`, databaseId: id }))
      }
      const issue = cursor ? { comments } : { body: 'Body', comments }
      return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
    }
    if (args.at(-1)?.includes('/comments')) {
      const comments = everyId.map((id) => ({ id, body: `Comment ${id}` }))
      return {
        stdout: args.includes('--paginate')
          ? comments.map((comment) => JSON.stringify(comment)).join('\n')
          : JSON.stringify(comments.slice(0, 100)),
        stderr: ''
      }
    }
    return { stdout: args.at(-1)?.endsWith('/issues/7') ? '{"body":"Body"}' : '', stderr: '' }
  })
}

beforeEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

it('reads every comment when an issue is opened', async () => {
  serveComments()
  const details = await getIssueDetailsViaGraphQL('/repo', 7, repository)
  expect(details?.comments.map((comment) => comment.id)).toEqual(everyId)
})

it('leaves the issue to the REST read instead of showing a short thread', async () => {
  serveComments({ failAtCursor: '200' })
  await expect(getIssueDetailsViaGraphQL('/repo', 7, repository)).resolves.toBeNull()
})

it('reads every comment over REST', async () => {
  serveComments()
  const { comments } = await getIssueBodyAndComments('/repo', 7, repository)
  expect(comments.map((comment) => comment.id)).toEqual(everyId)
})
