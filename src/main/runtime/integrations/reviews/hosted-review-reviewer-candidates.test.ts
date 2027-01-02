import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../../../git/command-runner/hosted-cli/glab-exec-file'
import {
  acquire as acquireGitHubSlot,
  release as releaseGitHubSlot
} from '../../../github/execution/github-operation-slots'
import { readGitHubReviewerCandidates } from '../../../github/issues/issue-field-options'
import { _resetKnownHostsCache } from '../../../gitlab/projects/gitlab-known-host-probe'
import { readGitLabReviewerCandidates } from '../../../gitlab/projects/project-label-and-member-lookup'
import {
  acquire as acquireGitLabSlot,
  release as releaseGitLabSlot
} from '../../../gitlab/requests/glab-request-admission'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { LAZY_INTEGRATION_RPC_METHOD_GROUPS } from '../../rpc/methods/lazy-integration-rpc-method-groups'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

function createDispatcher(repos: Repo[]): RpcDispatcher {
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => repos, getProjects: () => [] })
  )
  return new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
}

const LOCAL_REPO: Repo = {
  id: 'local',
  path: '/local/app',
  displayName: 'App',
  badgeColor: '#000',
  addedAt: 0
}
const GH_TARGET = {
  provider: 'github' as const,
  number: 7,
  prRepo: { host: 'github.com', owner: 'acme', repo: 'app' }
}
const GL_TARGET = {
  provider: 'gitlab' as const,
  number: 7,
  projectRef: { host: 'gitlab.example:8443', path: 'team/app' }
}
const ghUsers = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) =>
    JSON.stringify({ login: `u-${start + i}`, avatar_url: '' })
  ).join('\n')
const ghTeams = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => JSON.stringify({ slug: `t-${start + i}` })).join('\n')
const glMembers = (start: number, count: number) =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      id: start + i + 1,
      username: `m-${start + i}`,
      avatar_url: ''
    }))
  )
const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  )
const holdSlots = async (count: number, acquire: () => Promise<void>, release: () => void) => {
  await Promise.all(Array.from({ length: count }, () => acquire()))
  return () => {
    Array.from({ length: count }, () => release())
  }
}

beforeEach(() => {
  _resetKnownHostsCache()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  _resetKnownHostsCache()
})

it('enforces the 25 s reviewer candidate budget across host resolution and slot queueing before page 1', async () => {
  vi.useFakeTimers()
  const gh = vi.mocked(ghExecFileAsync).mockReset()
  const glab = vi.mocked(glabExecFileAsync).mockReset()

  let heldGh = 4
  const releaseGh = await holdSlots(4, acquireGitHubSlot, () => {
    if (heldGh > 0) {
      heldGh -= 1
      releaseGitHubSlot()
    }
  })
  try {
    // 4 busy slots exhaust the 25 s budget -> aborts acquire before issuing page 1.
    const expiredGh = settle(readGitHubReviewerCandidates('/local/app', GH_TARGET.prRepo, null))
    await vi.advanceTimersByTimeAsync(25_000)
    await expect(expiredGh).resolves.toMatchObject({ ok: false })
    expect(gh).not.toHaveBeenCalled()

    // When a slot frees after 20 s, page 1 only gets the remaining 5 s budget.
    gh.mockResolvedValueOnce({ stdout: '{"login":"maya","avatar_url":"a"}\n', stderr: '' })
    gh.mockResolvedValueOnce({ stdout: '{"slug":"web"}\n', stderr: '' })
    const lateGh = settle(readGitHubReviewerCandidates('/local/app', GH_TARGET.prRepo, null))
    await vi.advanceTimersByTimeAsync(20_000)
    heldGh -= 1
    releaseGitHubSlot()
    await expect(lateGh).resolves.toMatchObject({ ok: true })
    expect(gh.mock.calls[0]?.[1]?.timeout).toBeLessThanOrEqual(5_000)
  } finally {
    releaseGh()
  }

  // GitLab & GitHub: hanging host probes reject at 25 s BEFORE the probes settle.
  gh.mockClear()
  let resolveGlProbe: ((v: { stdout: string; stderr: string }) => void) | undefined
  let resolveGhProbe: ((v: { stdout: string; stderr: string }) => void) | undefined
  glab.mockImplementationOnce(() => new Promise((r) => (resolveGlProbe = r)))
  gh.mockImplementationOnce(() => new Promise((r) => (resolveGhProbe = r)))
  const slowGl = settle(readGitLabReviewerCandidates('/local/app', GL_TARGET.projectRef, null))
  const slowGh = settle(
    readGitHubReviewerCandidates(
      '/local/app',
      { host: 'ghe.example', owner: 'acme', repo: 'app' },
      null
    )
  )
  await vi.advanceTimersByTimeAsync(25_000)
  await expect(slowGl).resolves.toMatchObject({ ok: false })
  await expect(slowGh).resolves.toMatchObject({ ok: false })
  expect(glab.mock.calls.filter(([args]) => args[0] === 'api')).toHaveLength(0)
  expect(gh.mock.calls.filter(([args]) => args[0] === 'api')).toHaveLength(0)
  resolveGlProbe?.({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  resolveGhProbe?.({
    stdout: 'ghe.example\n  ✓ Logged in to ghe.example account dev\n',
    stderr: ''
  })
  await Promise.resolve()

  // GitLab: 4 busy slots exhaust the 25 s acquire timeout before issuing page 1.
  const releaseGl = await holdSlots(4, acquireGitLabSlot, releaseGitLabSlot)
  try {
    const expiredGl = settle(readGitLabReviewerCandidates('/local/app', GL_TARGET.projectRef, null))
    await vi.advanceTimersByTimeAsync(25_000)
    await expect(expiredGl).resolves.toMatchObject({ ok: false })
    expect(glab.mock.calls.filter(([args]) => args[0] === 'api')).toHaveLength(0)
  } finally {
    releaseGl()
  }
})

it('aborts and settles sibling GitHub team paging before releasing the slot when assignees fail', async () => {
  const gh = vi.mocked(ghExecFileAsync).mockReset()
  let teamsSignal: AbortSignal | undefined
  let resolveTeamsPage1: ((value: { stdout: string; stderr: string }) => void) | undefined
  gh.mockImplementation((args, opts) => {
    if (args[1]?.includes('/assignees')) {
      return Promise.reject(new Error('HTTP 500'))
    }
    teamsSignal = opts?.signal
    return new Promise((r) => (resolveTeamsPage1 = r))
  })
  const releaseHeld = await holdSlots(3, acquireGitHubSlot, releaseGitHubSlot)
  let nextSlotGranted = false
  try {
    const read = settle(readGitHubReviewerCandidates('/local/app', GH_TARGET.prRepo, null))
    await vi.waitFor(() => expect(teamsSignal?.aborted).toBe(true))
    const waiter = acquireGitHubSlot().then(() => (nextSlotGranted = true))
    await Promise.resolve()
    expect(nextSlotGranted).toBe(false)
    resolveTeamsPage1?.({ stdout: ghTeams(0, 100), stderr: '' })
    await expect(read).resolves.toMatchObject({ ok: false })
    await waiter
    expect(nextSlotGranted).toBe(true)
    expect(gh.mock.calls.filter(([args]) => args[1]?.includes('/teams'))).toHaveLength(1)
  } finally {
    if (nextSlotGranted) {
      releaseGitHubSlot()
    }
    releaseHeld()
  }
})

it('bounds oversized reviewer candidate pages and scales candidate CLI processes linearly at N and 10N', async () => {
  const dispatcher = createDispatcher([LOCAL_REPO])
  const gh = vi.mocked(ghExecFileAsync).mockReset()
  const glab = vi.mocked(glabExecFileAsync).mockReset()
  const read = (id: string, target: unknown) =>
    dispatcher.dispatch({
      id,
      authToken: '',
      method: 'hostedReview.reviewerCandidates',
      params: { repo: 'local', target }
    })

  // Oversized single page is capped at 1,000 users and 300 teams without requesting page 2.
  gh.mockResolvedValueOnce({ stdout: ghUsers(0, 1001), stderr: '' })
  gh.mockResolvedValueOnce({ stdout: ghTeams(0, 301), stderr: '' })
  const ghOver = await read('gh-oversized', GH_TARGET)
  expect(ghOver).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(ghOver, 'result'), 'users')).toHaveLength(1000)
  expect(Reflect.get(Reflect.get(ghOver, 'result'), 'teams')).toHaveLength(300)
  expect(gh).toHaveBeenCalledTimes(2)

  // GitHub N=1 page vs 10N=10 people pages (+3 team pages cap): 2 calls vs 13 calls.
  gh.mockReset()
  let ghPeoplePages = 1
  let ghTeamPages = 1
  gh.mockImplementation(async (args) => {
    const endpoint = args[1] ?? ''
    const page = Number(endpoint.match(/[?&]page=(\d+)/)?.[1] ?? '1')
    if (endpoint.includes('/assignees')) {
      const count = page < ghPeoplePages ? 100 : ghPeoplePages === 1 ? 50 : 100
      return { stdout: ghUsers((page - 1) * 100, count), stderr: '' }
    }
    const count = page < ghTeamPages ? 100 : ghTeamPages === 1 ? 20 : 100
    return { stdout: ghTeams((page - 1) * 100, count), stderr: '' }
  })
  const ghSmall = await read('gh-n', GH_TARGET)
  expect(ghSmall).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(ghSmall, 'result'), 'users')).toHaveLength(50)
  expect(gh).toHaveBeenCalledTimes(2)

  gh.mockClear()
  ghPeoplePages = 12
  ghTeamPages = 5
  const ghLarge = await read('gh-10n', GH_TARGET)
  expect(ghLarge).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(ghLarge, 'result'), 'users')).toHaveLength(1000)
  expect(Reflect.get(Reflect.get(ghLarge, 'result'), 'teams')).toHaveLength(300)
  expect(gh).toHaveBeenCalledTimes(13)

  // GitLab oversized single page is capped at 1,000 members without requesting page 2.
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  glab.mockResolvedValueOnce({
    stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: 2\r\n\r\n${glMembers(0, 1001)}`,
    stderr: ''
  })
  const glOver = await read('gl-oversized', GL_TARGET)
  expect(glOver).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(glOver, 'result'), 'users')).toHaveLength(1000)
  expect(glab.mock.calls.filter(([args]) => args[0] === 'api')).toHaveLength(1)

  // GitLab N=1 page vs 10N=10 pages scales linearly (1 vs 10 CLI calls) with zero extra auth probes.
  const authBefore = glab.mock.calls.filter(([args]) => args[0] === 'auth').length
  let glTotalPages = 1
  glab.mockImplementation(async (args) => {
    const page = Number(args.at(-1)?.match(/[?&]page=(\d+)/)?.[1] ?? '1')
    const next = page < glTotalPages ? String(page + 1) : ''
    return {
      stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: ${next}\r\n\r\n${glMembers((page - 1) * 100, 100)}`,
      stderr: ''
    }
  })
  const glApiCalls = () => glab.mock.calls.filter(([args]) => args[0] === 'api').length
  const beforeOne = glApiCalls()
  await expect(read('gl-n', GL_TARGET)).resolves.toMatchObject({ ok: true })
  expect(glApiCalls() - beforeOne).toBe(1)

  const beforeTen = glApiCalls()
  glTotalPages = 12
  const glTen = await read('gl-10n', GL_TARGET)
  expect(glTen).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(glTen, 'result'), 'users')).toHaveLength(1000)
  expect(glApiCalls() - beforeTen).toBe(10)
  expect(glab.mock.calls.filter(([args]) => args[0] === 'auth')).toHaveLength(authBefore)
})

it('preserves already-read candidate pages when the 25 s deadline lands mid-page after page 1', async () => {
  vi.useFakeTimers()
  const gh = vi.mocked(ghExecFileAsync).mockReset()
  const glab = vi.mocked(glabExecFileAsync).mockReset()
  const waitAbort = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) =>
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    )
  gh.mockImplementation((args, opts) => {
    const endpoint = args[1] ?? ''
    return endpoint.includes('page=1')
      ? Promise.resolve({
          stdout: endpoint.includes('/assignees') ? ghUsers(0, 100) : ghTeams(0, 100),
          stderr: ''
        })
      : waitAbort(opts?.signal)
  })
  const ghPartial = readGitHubReviewerCandidates('/local/app', GH_TARGET.prRepo, null)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(await ghPartial).toMatchObject({
    users: expect.arrayContaining([{ login: 'u-0', avatarUrl: '' }]),
    teams: expect.arrayContaining([{ slug: 't-0', combinedSlug: 'acme/t-0' }])
  })
  expect((await ghPartial).users).toHaveLength(100)

  glab.mockImplementation((args, opts) =>
    args[0] === 'auth'
      ? Promise.resolve({ stdout: 'gitlab.example:8443:\n', stderr: '' })
      : args.at(-1)?.includes('page=1')
        ? Promise.resolve({
            stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: 2\r\n\r\n${glMembers(0, 100)}`,
            stderr: ''
          })
        : waitAbort(opts?.signal)
  )
  const glPartial = readGitLabReviewerCandidates('/local/app', GL_TARGET.projectRef, null)
  await vi.advanceTimersByTimeAsync(25_000)
  expect((await glPartial).users).toHaveLength(100)
})
