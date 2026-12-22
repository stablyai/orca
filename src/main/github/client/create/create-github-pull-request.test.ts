import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { createGitHubPullRequest } from './create-github-pull-request'
import { getPullRequestFork } from './fork-pull-request-target'

const state = vi.hoisted(() => ({
  origin: { owner: 'me', repo: 'widget', host: 'github.com' },
  repoView: '',
  createError: ''
}))

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))
vi.mock('../../repositories/github-api-repository-remote-probe', async (load) => ({
  ...(await load<object>()),
  getOriginGitHubApiRepository: async () => state.origin
}))

const INPUT = { provider: 'github' as const, base: 'main', title: 'T', body: '', draft: true }
const FORK = '{"isFork":true,"parent":{"name":"widget","owner":{"login":"acme"}}}'
const IN_PARENT =
  'api -XPOST repos/acme/widget/pulls --input=- --jq=.html_url {"title":"T","body":"","base":"main","head":"me:fix","draft":true,"head_repo":"me/widget","maintainer_can_modify":true}'
const IN_OWN = 'pr create --repo me/widget --base main --title T --body-file - --head fix --draft '

beforeEach(() => {
  state.origin.host = 'github.com'
  state.repoView = FORK
  state.createError = ''
  vi.mocked(ghExecFileAsync).mockReset()
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'repo') {
      return { stdout: state.repoView, stderr: '' }
    }
    if (args[0] === 'api' && args[1] !== '-XPOST') {
      // Another fork has the same branch name, so only the owner-qualified head finds this one.
      const mine = args[1].includes('repos/acme/widget/pulls?') && args[1].includes('me%3Afix')
      const pull = { number: 7, html_url: 'https://github.com/acme/widget/pull/7' }
      return { stdout: JSON.stringify(mine ? [pull] : [pull, pull]), stderr: '' }
    }
    if (state.createError) {
      throw Object.assign(new Error('gh failed'), { stderr: state.createError, stdout: '' })
    }
    return { stdout: 'https://github.com/acme/widget/pull/7', stderr: '' }
  })
})

async function create(targetRepo?: string, head = 'fix') {
  const earlier = vi.mocked(ghExecFileAsync).mock.calls.length
  const result = await createGitHubPullRequest('/repo', { ...INPUT, head, targetRepo }, 'local')
  const calls = vi.mocked(ghExecFileAsync).mock.calls.slice(earlier)
  const [call, again] = calls.filter(([args]) => args[1] === 'create' || args[1] === '-XPOST')
  expect(again).toBeUndefined()
  const created = call && [call[1]?.host, ...call[0], call[1]?.stdin].join(' ')
  return { result, created }
}

// A wrong answer here publishes the title, body and branch name in the wrong repository.
it.each([
  ['the parent of a fork', FORK, 'acme/widget', 'github.com', IN_PARENT],
  ['the parent on Enterprise', FORK, 'acme/widget', 'ghe.test', IN_PARENT],
  ['the fork when its owner chose it', FORK, 'me/widget', 'github.com', IN_OWN],
  ['the fork when nothing is shown', FORK, undefined, 'github.com', IN_OWN]
])('creates in %s', async (_name, repoView, targetRepo, host, expected) => {
  state.repoView = repoView
  state.origin.host = host
  expect((await create(targetRepo)).created).toBe(`${host} ${expected}`)
})

it.each([
  ['GitHub names another parent', FORK, 'old-org/widget'],
  ['GitHub gives no clear answer', '{"isFork":true,"parent":null}', 'acme/widget'],
  ['the caller could not show that origin is no fork', '{"isFork":false,"parent":null}', '']
])('creates nothing when %s', async (_name, repoView, targetRepo) => {
  state.repoView = repoView
  const { result, created } = await create(targetRepo)
  expect(created).toBeUndefined()
  expect(result).toMatchObject({ ok: false, reason: 'target_unconfirmed' })
})

it('takes the main branch of a fork only to the parent', async () => {
  expect((await create('me/widget', 'main')).result).toMatchObject({ reason: 'same_base_branch' })
  expect((await create(undefined, 'main')).result).toMatchObject({ reason: 'same_base_branch' })
  expect(ghExecFileAsync).not.toHaveBeenCalled()
  expect((await create('acme/widget', 'main')).created).toContain('"head":"me:main"')
})

// Later pushes use this name, and `origin` is another repository here.
it('names the remote of the fork when origin is a local repository', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'orca-fork-'))
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '-q')
  git('remote', 'add', 'origin', repo)
  git('remote', 'add', 'github', 'https://github.com/me/widget.git')
  const fork = await getPullRequestFork(repo, state.origin, { executionHostId: 'local' })
  rmSync(repo, { recursive: true })
  expect(fork).toEqual({ origin: 'me/widget', remote: 'github', parent: 'acme/widget' })
})

it('finds the already open pull request in the parent by its fork owner', async () => {
  state.createError = 'Validation Failed (HTTP 422) A pull request already exists for me:fix.'
  expect((await create('acme/widget')).result).toMatchObject({ existingReview: { number: 7 } })
})

it('tells a missing permission apart from a rate limit', async () => {
  state.createError = 'Resource not accessible by personal access token (HTTP 403)'
  expect((await create('acme/widget')).result).toMatchObject({ reason: 'target_permission' })
  state.createError = 'HTTP 403: API rate limit exceeded'
  expect((await create('acme/widget')).result).toMatchObject({ reason: 'create_failed' })
})
