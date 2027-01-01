import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { _resetGiteaPullRequestScanCache } from '../gitea/pull-request-scan-cache'
import {
  invalidateHostedReviewBranchCache,
  readHostedReviewBranchCache
} from './hosted-review-branch-cache'
import { getHostedReviewCreationOptions } from '../runtime/workspaces/source-control/hosted-review-checkouts'
import type { Repo } from '#shared/repository/repo-types'
import { createHostedReview } from './hosted-review-creation'
import { hasUncommittedChanges } from './hosted-review-creation-git-state'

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
  git('config', 'status.showUntrackedFiles', 'normal')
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
  setMainHttpClient({
    fetch: async (_url: string | URL, init?: RequestInit) => {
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
    },
    proxySession: () => null
  })
})

afterEach(() => {
  _resetGiteaPullRequestScanCache()
  invalidateHostedReviewBranchCache(repoPath, 'local')
  setMainHttpClient(null)
  vi.unstubAllEnvs()
})

function submitReview(
  base: string,
  head = 'refs/heads/Feature'
): ReturnType<typeof createHostedReview> {
  return createHostedReview(
    repoPath,
    {
      provider: 'gitea',
      base,
      head,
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

it('ignores a nested shared link but blocks review creation for an untracked sibling', async () => {
  const primary = join(root, 'primary')
  const local = join(repoPath, 'local')
  const sharedPath = 'local/settings'
  const source = join(primary, sharedPath)
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'settings.json'), '{}')
  mkdirSync(local)
  onTestFinished(() => rmSync(local, { recursive: true, force: true }))
  symlinkSync(source, join(repoPath, sharedPath), process.platform === 'win32' ? 'junction' : 'dir')

  const options = { sharedLinks: { repoPath: primary, paths: [sharedPath] } }
  expect(await hasUncommittedChanges(repoPath, 'local', options)).toBe(false)

  writeFileSync(join(local, 'notes.txt'), 'user work')
  expect(await hasUncommittedChanges(repoPath, 'local', options)).toBe(true)
})

it('submits the name on the server for a branch renamed after its push', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoPath, stdio: 'pipe' })
  git('switch', '-c', 'pushed')
  git('update-ref', 'refs/remotes/origin/pushed', 'HEAD')
  git('branch', '--set-upstream-to=origin/pushed')
  git('branch', '-m', 'renamed')
  onTestFinished(() => {
    git('switch', 'Feature')
  })

  expect(await submitReview('main', 'refs/heads/renamed')).toMatchObject({ ok: true })
  expect(submissions).toEqual([expect.objectContaining({ base: 'main', head: 'pushed' })])

  submissions = []
  git('branch', '-c', 'renamed', 'copy')
  git('switch', 'copy')
  expect(await submitReview('main', 'refs/heads/copy')).toMatchObject({ ok: true })
  expect(submissions).toEqual([expect.objectContaining({ base: 'main', head: 'copy' })])
})

it('recovers a just-merged PR against the submitted HEAD if the checkout moves', async () => {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repoPath, encoding: 'utf8' }).trim()
  const submitted = git('rev-parse', 'HEAD')
  onTestFinished(() => {
    git('update-ref', 'HEAD', submitted)
  })
  let created = false
  setMainHttpClient({
    fetch: async (target, init) => {
      if (init?.method === 'POST') {
        created = true
        git('update-ref', 'HEAD', 'HEAD^')
        return new Response('{"number":', {
          status: 201,
          headers: { 'content-type': 'application/json' }
        })
      }
      if (new URL(target).pathname.endsWith('/commits')) {
        return Response.json([{ sha: submitted }])
      }
      return Response.json(
        created
          ? [
              {
                number: 701,
                html_url: 'https://codeberg.org/fixture/repo/pulls/701',
                title: 'Existing review',
                state: 'closed',
                merged: true,
                head: { label: 'Feature', ref: 'refs/pull/701/head' }
              }
            ]
          : []
      )
    },
    proxySession: () => null
  })

  expect(await submitReview('origin/main')).toMatchObject({
    code: 'already_exists',
    existingReview: { number: 701 }
  })
})

it("drops the project's cached no-review answer when a linked worktree creates one", async () => {
  const project: Repo = {
    id: 'project',
    path: join(root, 'project'),
    displayName: 'project',
    badgeColor: '',
    addedAt: 1
  }
  onTestFinished(() => invalidateHostedReviewBranchCache(project.path, 'local'))
  let lookups = 0
  const read = () =>
    readHostedReviewBranchCache(
      { repoPath: project.path, executionHostId: 'local', branch: 'Feature' },
      { headOid: null },
      async () => {
        lookups += 1
        return null
      }
    )
  await read()

  // `repoPath` stands for the linked worktree; the project's cards read `project.path`.
  const result = await createHostedReview(
    repoPath,
    { provider: 'gitea', base: 'main', head: 'refs/heads/Feature', title: 'Review refs' },
    'local',
    await getHostedReviewCreationOptions(project)
  )
  await read()

  expect(result.ok).toBe(true)
  expect(lookups).toBe(2)
})
