import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { _resetGiteaPullRequestScanCache } from '../gitea/pull-request-scan-cache'
import { invalidateHostedReviewBranchCache } from './hosted-review-branch-cache'
import { createHostedReview, getHostedReviewCreationEligibility } from './hosted-review-creation'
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

function forgeReview(number: number, branch: string, state = 'open') {
  return {
    number,
    html_url: `https://codeberg.org/fixture/repo/pulls/${number}`,
    title: 'Existing review',
    state,
    head: { label: branch, ref: `refs/pull/${number}/head` }
  }
}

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
        created ? [{ ...forgeReview(701, 'Feature', 'closed'), merged: true }] : []
      )
    },
    proxySession: () => null
  })

  expect(await submitReview('origin/main')).toMatchObject({
    code: 'already_exists',
    existingReview: { number: 701 }
  })
})

it.each([
  ['found', { ok: false, reason: 'existing_review' }],
  ['absent', { ok: true, number: 17 }],
  ['failed', { ok: false, reason: 'review_lookup_unavailable' }]
] as const)('uses a head-filtered lookup when the branch is %s', async (lookup, expected) => {
  if (lookup === 'found') {
    const remoteHead = 'refs/remotes/origin/HEAD'
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: repoPath })
    }
    git('update-ref', '-d', 'refs/remotes/origin/feature')
    git('update-ref', 'refs/remotes/origin/Feature', 'HEAD')
    git('symbolic-ref', remoteHead, 'refs/remotes/origin/Feature')
    onTestFinished(() => {
      git('symbolic-ref', '--delete', remoteHead)
      git('update-ref', '-d', 'refs/remotes/origin/Feature')
      git('update-ref', 'refs/remotes/origin/feature', 'HEAD')
    })
  }
  let headLookups = 0
  setMainHttpClient({
    fetch: async (target: string | URL, init?: RequestInit) => {
      const url = new URL(target)
      if (init?.method === 'POST') {
        submissions.push(JSON.parse(String(init.body)))
        return Response.json(forgeReview(17, 'Feature'))
      }
      if (url.searchParams.get('head') !== 'Feature' || url.searchParams.get('state') !== 'all') {
        throw new Error(`Unexpected lookup ${url}`)
      }
      headLookups++
      if (lookup === 'failed') {
        return new Response(null, { status: 503 })
      }
      return Response.json(lookup === 'found' ? [forgeReview(700, 'Feature', 'closed')] : [])
    },
    proxySession: () => null
  })

  expect(await submitReview('origin/main')).toMatchObject(expected)
  expect(headLookups).toBe(1)
  expect(submissions).toEqual(
    lookup === 'absent' ? [expect.objectContaining({ base: 'main', head: 'Feature' })] : []
  )
})

function forgeApiNotFound(): Response {
  return Response.json(
    { message: 'not found', url: 'https://codeberg.org/api/swagger' },
    { status: 404 }
  )
}

it.each([
  ['scan match', { ok: false, reason: 'existing_review' }],
  ['exact match', { ok: false, reason: 'existing_review' }],
  ['stale exact match', { ok: true, number: 17 }],
  ['exact miss', { ok: true, number: 17 }],
  ['permission-masked 404', { ok: false, reason: 'review_lookup_unavailable' }],
  ['unsupported exact lookup', { ok: false, reason: 'review_lookup_unavailable' }],
  ['failed exact lookup', { ok: false, reason: 'review_lookup_unavailable' }]
] as const)(
  'uses a capped scan when the server ignores head filtering (%s)',
  async (lookup, expected) => {
    let exactLookups = 0
    const stale = { ...forgeReview(702, 'Feature', 'closed'), merged: true }
    setMainHttpClient({
      fetch: async (target: string | URL, init?: RequestInit) => {
        const url = new URL(target)
        if (init?.method === 'POST') {
          submissions.push(JSON.parse(String(init.body)))
          return Response.json(forgeReview(17, 'Feature'))
        }
        if (url.pathname.endsWith('/pulls/702/commits')) {
          return Response.json([{ sha: 'a'.repeat(40) }])
        }
        if (url.pathname === '/api/v1/repos/fixture/repo/pulls') {
          if (lookup === 'permission-masked 404' && exactLookups > 0) {
            return forgeApiNotFound()
          }
          // The older server ignores the head parameter and returns an unrelated PR first.
          const page = Number(url.searchParams.get('page') ?? '1')
          const limit = Number(url.searchParams.get('limit'))
          return Response.json(
            Array.from({ length: limit }, (_, index) => {
              if (lookup === 'stale exact match' && page === 1 && index === 1) {
                return stale
              }
              return forgeReview(
                (page - 1) * 50 + index + 1,
                lookup === 'scan match' && page === 5 ? 'Feature' : 'other'
              )
            })
          )
        }
        if (
          lookup === 'exact match' &&
          url.pathname === '/api/v1/repos/fixture/repo/pulls/main/fixture%3AFeature'
        ) {
          return forgeApiNotFound()
        }
        if (url.pathname !== '/api/v1/repos/fixture/repo/pulls/origin%2Ftopic/fixture%3AFeature') {
          throw new Error(`Unexpected lookup ${url}`)
        }
        exactLookups++
        switch (lookup) {
          case 'exact match':
            return Response.json(forgeReview(700, 'Feature'))
          case 'stale exact match':
            return Response.json(stale)
          case 'exact miss':
          case 'permission-masked 404':
            return forgeApiNotFound()
          case 'unsupported exact lookup':
            return new Response('404 page not found\n', { status: 404 })
          case 'failed exact lookup':
            return new Response(null, { status: 503 })
          case 'scan match':
            throw new Error('A review within the scan should block creation')
        }
      },
      proxySession: () => null
    })

    if (lookup === 'exact match') {
      await expect(
        getHostedReviewCreationEligibility({
          repoPath,
          branch: 'Feature',
          base: 'origin/main',
          hasUpstream: true,
          executionHostId: 'local'
        })
      ).resolves.toMatchObject({ canCreate: true, reviewLookupOutcome: 'not_found' })
    }
    expect(await submitReview('refs/heads/origin/topic')).toMatchObject(expected)
    expect(exactLookups).toBe(lookup === 'scan match' ? 0 : 1)
    expect(submissions).toEqual(
      lookup === 'exact miss' || lookup === 'stale exact match'
        ? [expect.objectContaining({ base: 'origin/topic', head: 'Feature' })]
        : []
    )
  }
)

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
