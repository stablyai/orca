import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { getMergeRequestForBranchOrThrow } from './merge-request-lookup'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

let repoPath: string
let git: (...args: string[]) => void
let isFork: boolean
let forkPath: string
let reviews: { project: string; iid: number; state: string; branch?: string }[]
let parentFailure: string | null
let asked: string[]

function answer(url: string): unknown {
  const query = new URLSearchParams(url.split('?')[1])
  const [, encoded, list, iid] = /^projects\/([^/?]+)(\/merge_requests)?(?:\/(\d+))?/.exec(url)!
  const project = decodeURIComponent(encoded)
  asked.push(`${project}${list ? (iid ? ` !${iid}` : ' list') : ''}`)
  if (!list) {
    return {
      id: 2,
      path_with_namespace: forkPath,
      ...(isFork ? { forked_from_project: { id: 1, path_with_namespace: 'team/orca' } } : {})
    }
  }
  if (project === 'team/orca' && parentFailure) {
    throw new Error(parentFailure)
  }
  const rows = reviews
    .filter((review) => review.project === project)
    .map((review) => ({
      iid: review.iid,
      state: review.state,
      title: 'Demo',
      source_project_id: 2,
      target_project_id: project === 'me/orca' ? 2 : 1,
      source_branch: review.branch ?? 'demo',
      target_branch: 'release',
      updated_at: '2026-01-01T00:00:00Z',
      sha: 'a'.repeat(40)
    }))
  if (!iid) {
    return rows.filter(
      (row) =>
        row.source_branch === query.get('source_branch') &&
        ['all', row.state].includes(query.get('state')!)
    )
  }
  const row = rows.find((candidate) => candidate.iid === Number(iid))
  if (!row) {
    throw new Error('glab: 404 Not Found (HTTP 404)')
  }
  return row
}

async function look(): Promise<{ found: string; asked: string[] }> {
  asked = []
  const found = await getMergeRequestForBranchOrThrow(repoPath, 'demo').then(
    (review) =>
      review
        ? `${review.projectRef?.path} !${review.number} base ${review.baseRefName ?? 'withheld'}`
        : 'none',
    () => 'unavailable'
  )
  return { found, asked }
}

beforeEach(() => {
  _resetKnownHostsCache()
  repoPath = mkdtempSync(join(tmpdir(), 'orca-gitlab-fork-'))
  git = (...args) => {
    execFileSync('git', args, { cwd: repoPath, stdio: 'ignore' })
  }
  git('init', '-b', 'demo')
  git('remote', 'add', 'origin', 'https://gitlab.com/me/orca.git')
  git('config', 'branch.demo.remote', 'origin')
  git('config', 'branch.demo.merge', 'refs/heads/demo')
  isFork = true
  forkPath = 'me/orca'
  reviews = []
  parentFailure = null
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const url = args.find((arg) => arg.startsWith('projects/'))
    return { stdout: url ? JSON.stringify(answer(url)) : '', stderr: '' }
  })
})

afterEach(() => {
  rmSync(repoPath, { recursive: true, force: true })
})

it('never asks a second project when origin is not a fork', async () => {
  isFork = false
  expect(await look()).toEqual({ found: 'none', asked: ['me/orca', 'me/orca list'] })
  expect(await look()).toEqual({ found: 'none', asked: ['me/orca list'] })
})

it('shows an open merge request inside the fork without asking the parent', async () => {
  reviews = [
    { project: 'me/orca', iid: 3, state: 'opened' },
    { project: 'team/orca', iid: 7, state: 'opened' }
  ]
  expect(await look()).toEqual({
    found: 'me/orca !3 base release',
    asked: ['me/orca', 'me/orca list', 'me/orca !3']
  })
})

it('finds the open merge request into the parent and withholds its base', async () => {
  reviews = [
    { project: 'me/orca', iid: 3, state: 'closed' },
    { project: 'team/orca', iid: 7, state: 'opened' }
  ]
  expect(await look()).toEqual({
    found: 'team/orca !7 base withheld',
    asked: ['me/orca', 'me/orca list', 'team/orca list', 'team/orca !7']
  })
  reviews = [
    { project: 'me/orca', iid: 4, state: 'opened' },
    { project: 'team/orca', iid: 7, state: 'opened' }
  ]
  expect((await look()).found).toBe('me/orca !4 base release')
})

it.each(['glab: 403 Forbidden (HTTP 403)', 'glab: 404 Not Found (HTTP 404)'])(
  'keeps the answer of the fork when the parent refuses with "%s"',
  async (refusal) => {
    parentFailure = refusal
    expect(await look()).toEqual({
      found: 'none',
      asked: ['me/orca', 'me/orca list', 'team/orca list']
    })
    reviews = [{ project: 'me/orca', iid: 3, state: 'closed' }]
    expect(await look()).toEqual({
      found: 'me/orca !3 base release',
      asked: ['me/orca list', 'team/orca list', 'me/orca !3']
    })
  }
)

it('never confirms an absence after an unclear failure of the parent', async () => {
  parentFailure = 'glab api projects/team%2Fforbidden: 502 Bad Gateway (HTTP 502)'
  expect((await look()).found).toBe('unavailable')
  reviews = [{ project: 'me/orca', iid: 3, state: 'opened' }]
  expect((await look()).found).toBe('me/orca !3 base release')
})

it('leaves completed merge requests of the parent alone', async () => {
  reviews = [
    { project: 'team/orca', iid: 7, state: 'closed' },
    { project: 'team/orca', iid: 8, state: 'merged' }
  ]
  expect(await look()).toEqual({
    found: 'none',
    asked: ['me/orca', 'me/orca list', 'team/orca list']
  })
})

it('never shows the merge request of the default branch on a branch started from it', async () => {
  forkPath = 'Me/orca'
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('commit', '--allow-empty', '-m', 'demo')
  git('update-ref', 'refs/remotes/origin/trunk', 'HEAD')
  git('config', 'push.default', 'current')
  git('config', 'branch.demo.merge', 'refs/heads/trunk')
  reviews = [{ project: 'team/orca', iid: 7, state: 'opened', branch: 'trunk' }]
  expect((await look()).found).toBe('none')
  for (const pushDefault of ['upstream', 'simple', 'nothing']) {
    git('config', 'push.default', pushDefault)
    expect((await look()).asked).not.toContain('team/orca list')
  }
  git('config', 'push.default', 'current')
  reviews = [{ project: 'team/orca', iid: 7, state: 'opened' }]
  expect((await look()).found).toBe('team/orca !7 base withheld')
})
