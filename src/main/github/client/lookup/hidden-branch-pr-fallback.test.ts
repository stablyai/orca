import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import type { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  createLinkedWorktreeFixture,
  fixtureGit,
  restoreGitConfigEnv,
  type LinkedWorktreeFixture
} from './tracked-upstream-worktrees.test-support'

const gh = vi.hoisted(() => vi.fn<typeof ghExecFileAsync>())
vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: gh }))

import { getPRForBranchOutcome } from './pr-for-branch-outcome'

type FakePR = {
  owner: 'fork' | 'upstream'
  number: number
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  head: string
  commits?: string[]
  exactRead?: 'missing' | 'failing'
}

const roots: string[] = []
const savedEnv = {
  global: process.env.GIT_CONFIG_GLOBAL,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM
}
let fixture: LinkedWorktreeFixture

const merged: FakePR = { owner: 'fork', number: 41, state: 'MERGED', head: 'fork:feature' }
const unrelated: FakePR = { owner: 'upstream', number: 41, state: 'OPEN', head: 'stranger:topic' }
const prUrl = ({ owner, number }: FakePR) => `https://github.com/${owner}/app/pull/${number}`
const ghError = (stderr: string, stdout = '') =>
  Object.assign(new Error(stderr), { stderr, stdout })

function restPR(pr: FakePR) {
  const [login, ref] = pr.head.split(':')
  return {
    number: pr.number,
    title: 'Fixture PR',
    state: pr.state === 'OPEN' ? 'open' : 'closed',
    merged_at: pr.state === 'MERGED' ? '2026-01-01T00:00:00Z' : null,
    html_url: prUrl(pr),
    base: { ref: 'main' },
    head: { ref, sha: 'a'.repeat(40), repo: { name: 'app', owner: { login } } }
  }
}

function graphqlPR(pr: FakePR) {
  const [login, headRefName] = pr.head.split(':')
  return {
    number: pr.number,
    title: 'Fixture PR',
    state: pr.state,
    url: prUrl(pr),
    updatedAt: '2026-01-01T00:00:00Z',
    isDraft: false,
    mergeable: 'UNKNOWN',
    reviewDecision: null,
    mergeStateStatus: null,
    autoMergeRequest: null,
    baseRefName: 'main',
    headRefName,
    baseRefOid: null,
    headRefOid: 'a'.repeat(40),
    headRepositoryOwner: { login },
    headRepository: { name: 'app' },
    commits: null
  }
}

/** Answers branch lists, exact PR reads and a PR's commits; every other request is a 404. */
function fakeGitHub(...prs: FakePR[]) {
  gh.mockImplementation(async (args) => {
    const [, owner, head] =
      /^repos\/(\w+)\/app\/pulls\?head=([^&]+)/.exec(decodeURIComponent(args[1])) ?? []
    if (head) {
      const listed = prs.filter((pr) => pr.owner === owner && pr.head === head).map(restPR)
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(listed)}`, stderr: '' }
    }
    const pr = prs.find(
      ({ owner, number }) =>
        args[1] === `repos/${owner}/app/pulls/${number}` ||
        (args.includes(`owner=${owner}`) && args.includes(`number=${number}`))
    )
    const commits = prs.find(
      ({ owner, number }) =>
        args[1] === `repos/${owner}/app/pulls/${number}/commits?per_page=100&page=1`
    )?.commits
    if (commits) {
      return { stdout: JSON.stringify(commits.map((sha) => ({ sha }))), stderr: '' }
    }
    if (pr?.exactRead === 'failing') {
      throw ghError('gh: Bad Gateway (HTTP 502)')
    }
    if (pr?.exactRead === 'missing' && args[1] === 'graphql') {
      const errors = [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'] }]
      const payload = { data: { repository: { pullRequest: null } }, errors }
      throw ghError('gh: Could not resolve to a PullRequest', JSON.stringify(payload))
    }
    if (pr && args[1] === 'graphql') {
      const payload = { data: { repository: { pullRequest: graphqlPR(pr) } } }
      return { stdout: JSON.stringify(payload), stderr: '' }
    }
    throw ghError('gh: Not Found (HTTP 404)')
  })
}

function lookup(fallbackPRNumber: number, currentHeadOid?: string) {
  return getPRForBranchOutcome(fixture.worktreePath, 'feature', null, null, fallbackPRNumber, {
    userRefresh: true,
    acceptMergedFallbackPR: true,
    currentHeadOid
  })
}

beforeEach(async () => {
  gh.mockReset()
  fixture = await createLinkedWorktreeFixture(roots)
  const { repoPath, worktreePath } = fixture
  fixtureGit(repoPath, 'remote', 'set-url', 'origin', 'https://github.com/fork/app.git')
  fixtureGit(repoPath, 'remote', 'set-url', 'fork', 'https://github.com/fork/app.git')
  fixtureGit(repoPath, 'remote', 'add', 'upstream', 'https://github.com/upstream/app.git')
  fixtureGit(worktreePath, 'commit', '--quiet', '--allow-empty', '-m', 'after the merge')
})

afterEach(async () => {
  restoreGitConfigEnv(savedEnv)
  await removeTempDirs(roots.splice(0))
})

describe('a remembered PR number after its PR merged and the branch moved on', () => {
  it('stays in the repository where the branch found it', async () => {
    fakeGitHub(merged, unrelated)

    await expect(lookup(41)).resolves.toMatchObject({ kind: 'found', pr: { url: prUrl(merged) } })
    const head = fixtureGit(fixture.worktreePath, 'rev-parse', 'HEAD')
    await expect(lookup(41, head)).resolves.toMatchObject({ kind: 'no-pr' })
  })

  it.each([
    { exactRead: 'missing', outcome: { kind: 'no-pr' } },
    { exactRead: 'failing', outcome: { kind: 'upstream-error', errorType: 'server_error' } }
  ] as const)('tries no other repository when that read is $exactRead', async (row) => {
    fakeGitHub({ ...merged, exactRead: row.exactRead }, unrelated)

    await expect(lookup(41)).resolves.toMatchObject(row.outcome)
  })

  it('still finds a different remembered number in any repository', async () => {
    const other: FakePR = { ...unrelated, number: 42 }
    fakeGitHub(merged, other)

    await expect(lookup(42)).resolves.toMatchObject({ kind: 'found', pr: { url: prUrl(other) } })
  })
})

it('still finds a remembered number in any repository when the branch has no PR', async () => {
  fakeGitHub(unrelated)

  await expect(lookup(41)).resolves.toMatchObject({ kind: 'found', pr: { url: prUrl(unrelated) } })
})

it('drops a closed PR only once the branch holds a commit that PR never had', async () => {
  const [prHead, olderHead, newerHead] = ['a', 'b', 'c'].map((digit) => digit.repeat(40))
  const closed: FakePR = { owner: 'fork', number: 43, state: 'CLOSED', head: 'fork:feature' }
  const found = { kind: 'found', pr: { number: 43, state: 'closed' } }

  fakeGitHub(closed)
  await expect(lookup(43, newerHead)).resolves.toMatchObject(found)

  fakeGitHub({ ...closed, commits: [olderHead, prHead] })
  await expect(lookup(43, newerHead)).resolves.toMatchObject({ kind: 'no-pr' })
  await expect(lookup(43, prHead)).resolves.toMatchObject(found)
  await expect(lookup(43, olderHead)).resolves.toMatchObject(found)
  await expect(
    getPRForBranchOutcome(fixture.worktreePath, 'feature', 43, null, null, {
      currentHeadOid: newerHead
    })
  ).resolves.toMatchObject(found)
})
