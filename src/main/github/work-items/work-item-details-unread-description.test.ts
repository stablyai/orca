// A description GitHub did not return must never reach the editor as an empty one.
import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getWorkItemDetails } from './work-item-details'

const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))
vi.mock('../repositories/github-repository-identity', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withGitHubRepoExecution: (
    _path: string,
    _connection: unknown,
    _options: unknown,
    run: () => unknown
  ) => run()
}))
vi.mock('../repositories/github-api-repository', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({ ownerRepo: repository })
}))
vi.mock('../client/fetch/get-work-item', () => {
  const found = (number: number, type: 'issue' | 'pr') => ({
    item: {
      id: `${type}:${number}`,
      type,
      number,
      title: 'Title',
      state: 'open',
      url: `https://github.com/acme/project/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
      labels: [],
      updatedAt: '2026-01-01T00:00:00Z',
      author: 'octocat'
    },
    repository
  })
  return {
    getWorkItemWithRepository: async (_path: string, number: number, type: 'issue' | 'pr') =>
      found(number, type),
    getWorkItemWithExactRepository: async (
      _path: string,
      _repository: unknown,
      number: number,
      type: 'issue' | 'pr'
    ) => found(number, type)
  }
})

type Reads = { graphqlBody?: string; restBody?: string | null; rest?: Record<string, unknown> }

/** Answers only the reads named here; every other gh call fails like a dropped connection. */
function answer({ graphqlBody, restBody, rest = {} }: Reads): void {
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const endpoint = args.find((arg) => arg.startsWith('repos/'))?.split('?')[0]
    if (endpoint !== undefined && endpoint in rest) {
      return { stdout: JSON.stringify(rest[endpoint]), stderr: '' }
    }
    if (graphqlBody !== undefined && args.some((arg) => arg.includes('headRefOid baseRefOid'))) {
      const pullRequest = {
        body: graphqlBody,
        headRefOid: 'head',
        baseRefOid: 'base',
        participants: { nodes: [] }
      }
      return { stdout: JSON.stringify({ data: { repository: { pullRequest } } }), stderr: '' }
    }
    if (restBody !== undefined && args.at(-1) === 'repos/acme/project/pulls/7') {
      const pull = { body: restBody, head: { sha: 'head' }, base: { sha: 'base' } }
      return { stdout: JSON.stringify(pull), stderr: '' }
    }
    throw new Error('connection reset')
  })
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it.each([
  ['pr', undefined],
  ['pr', repository],
  ['issue', undefined],
  ['issue', repository]
] as const)(
  'marks the %s description unavailable when it cannot be read (addressed repository: %o)',
  async (type, addressed) => {
    answer({})
    await expect(
      getWorkItemDetails('/repo', 7, type, null, {}, undefined, addressed)
    ).resolves.toMatchObject({ item: { number: 7 }, bodyUnavailable: true })
  }
)

it('keeps the files of a pull request whose description cannot be read', async () => {
  answer({
    rest: {
      'repos/acme/project/pulls/7/files': [
        { filename: 'src/a.ts', status: 'modified', additions: 2, deletions: 1, changes: 3 }
      ]
    }
  })
  await expect(getWorkItemDetails('/repo', 7, 'pr')).resolves.toMatchObject({
    bodyUnavailable: true,
    files: [{ path: 'src/a.ts' }]
  })
})

it('keeps the comments of an issue whose description cannot be read', async () => {
  answer({
    rest: {
      'repos/acme/project/issues/7/comments': [
        {
          id: 1,
          user: { login: 'hubot', avatar_url: '' },
          body: 'Still happens',
          created_at: '2026-01-01T00:00:00Z',
          html_url: 'https://github.com/acme/project/issues/7#issuecomment-1'
        }
      ]
    }
  })
  await expect(getWorkItemDetails('/repo', 7, 'issue')).resolves.toMatchObject({
    bodyUnavailable: true,
    comments: [{ body: 'Still happens' }]
  })
})

it('keeps a pull request description with a screenshot when its image links cannot be read', async () => {
  const body =
    'Steps\n\n![shot](https://github.com/user-attachments/assets/0f0f0f0f-0000-4000-8000-000000000000)'
  answer({ graphqlBody: body })
  const details = await getWorkItemDetails('/repo', 7, 'pr')
  expect(details).toMatchObject({ body, headSha: 'head', baseSha: 'base' })
  expect(details?.bodyUnavailable).toBeUndefined()
})

it('still loads a pull request that really has no description', async () => {
  answer({ restBody: null })
  const details = await getWorkItemDetails('/repo', 7, 'pr')
  expect(details?.body).toBe('')
  expect(details?.bodyUnavailable).toBeUndefined()
})
