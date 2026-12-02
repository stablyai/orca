import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createHostedReview } from './hosted-review-creation'
import { getPullRequestDraftContext } from '../text-generation/pull-request-context/pull-request-context'

const forgeRemoteUrl = 'https://codeberg.org/fixture/repo.git'
let root: string
let repoPath: string
let remotePath: string
let submissions: unknown[]

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-review-refs-'))
  repoPath = join(root, 'worktree')
  remotePath = join(root, 'published.git')
  const hooks = join(root, 'empty-hooks')
  mkdirSync(hooks)
  execFileSync('git', ['init', '--initial-branch=Feature', repoPath], { stdio: 'pipe' })
  execFileSync('git', ['init', '--bare', remotePath], { stdio: 'pipe' })
  execFileSync('git', ['-C', remotePath, 'config', 'core.hooksPath', hooks], { stdio: 'pipe' })
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repoPath, stdio: 'pipe' })
  }
  git('config', 'core.hooksPath', hooks)
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-m',
    'Fixture'
  )
  git('branch', 'origin/topic')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-m',
    'Review change'
  )
  git('remote', 'add', 'origin', forgeRemoteUrl)
  git('remote', 'add', 'team/origin', 'https://example.test/fixture/repo.git')
  git('update-ref', 'refs/remotes/origin/published-head', 'HEAD')
  git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('update-ref', 'refs/remotes/team/origin/main', 'HEAD')
  git('update-ref', 'refs/remotes/origin/origin/main', 'HEAD')
  git('update-ref', 'refs/remotes/origin/origin/topic', 'refs/heads/origin/topic')
  git('update-ref', 'refs/remotes/origin/topic', 'HEAD')
  git('push', remotePath, 'refs/heads/origin/topic', 'HEAD:refs/heads/topic')
  git('update-ref', '-d', 'refs/heads/origin/topic')
  git('update-ref', 'refs/remotes/origin/other', 'HEAD')
  git('update-ref', 'refs/remotes/upstream/Feature', 'HEAD')
  git('config', 'branch.Feature.remote', 'origin')
  git('config', 'branch.Feature.merge', 'refs/heads/published-head')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  submissions = []
  vi.stubEnv('ORCA_GITEA_TOKEN', 'fixture-token')
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://codeberg.org')
  vi.stubGlobal('fetch', async (_url: URL, init?: RequestInit) => {
    if (init?.method !== 'POST') {
      return Response.json([])
    }
    submissions.push(JSON.parse(String(init.body)))
    return Response.json({
      number: 17,
      html_url: 'https://codeberg.org/fixture/repo/pulls/17',
      title: 'Review refs',
      state: 'open',
      head: { ref: 'Feature' }
    })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function submitReview(base: string): ReturnType<typeof createHostedReview> {
  return createHostedReview(
    repoPath,
    {
      provider: 'gitea',
      base,
      head: 'refs/heads/Feature',
      title: 'Review refs'
    },
    'local'
  )
}

it.each([
  ['feature', 'feature'],
  ['refs/heads/origin/topic', 'origin/topic'],
  ['refs/remotes/origin/origin/topic', 'origin/topic'],
  ['refs/remotes/team/origin/main', 'main'],
  ['origin/origin/topic', 'origin/topic'],
  ['origin/main', 'main']
])('creates a review for base %s with the exact branch name', async (base, expectedBase) => {
  expect(await submitReview(base)).toMatchObject({ ok: true, number: 17 })
  expect(submissions).toEqual([expect.objectContaining({ base: expectedBase, head: 'Feature' })])
})

it.each([
  ['refs/heads/Feature', 'default_branch'],
  ['refs/heads/origin/other', 'base_not_on_remote'],
  ['origin/origin/other', 'base_not_on_remote']
])('rejects %s without submitting a review', async (base, reason) => {
  expect(await submitReview(base)).toMatchObject({ ok: false, reason })
  expect(submissions).toEqual([])
})

it.each(['refs/heads/origin/topic', 'refs/remotes/origin/origin/topic'])(
  'generates review context against published base %s without a local branch',
  async (base) => {
    const context = await getPullRequestDraftContext(
      async (args) => ({
        stdout: execFileSync(
          'git',
          [
            '-c',
            'protocol.allow=never',
            '-c',
            'protocol.file.allow=always',
            '-c',
            `url.${remotePath}.insteadOf=${forgeRemoteUrl}`,
            ...args
          ],
          { cwd: repoPath, encoding: 'utf8', stdio: 'pipe' }
        )
      }),
      { base, currentTitle: '', currentBody: '', currentDraft: false }
    )

    expect(context).toMatchObject({ base, commitSummary: '- Review change' })
  }
)
