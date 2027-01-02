import { expect, it, vi } from 'vitest'
import * as routing from '../../../git/command-runner/host-routing/wsl-command-resolution'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { execFileCaptureToTermination } from '../../../git/command-runner/process-capture/exec-file-capture'
import { acquire, hasSpareSlot, release } from '../../execution/github-operation-slots'
import { resolveRerunCheckTarget } from '#shared/github/checks/rerun-check-target'
import type { GitHubRerunPRCheckInput, PRCheckDetail } from '#shared/github/checks/check-types'
import { getPRChecksObservation } from './get-pr-checks'
import { getPRCheckDetails } from './get-pr-check-details'
import { rerunPRCheck, rerunPRChecks } from './rerun-pr-checks'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', { spy: true })
vi.mock('../../../git/command-runner/process-capture/exec-file-capture', () => ({
  execFileCaptureToTermination: vi.fn()
}))
vi.mock('../../repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  })
}))
vi.mock('./get-pr-checks', { spy: true })

it.each([
  { status: 'completed', count: 121, truncate: true },
  { status: 'in_progress', count: 100, truncate: false }
])(
  'shows failures after 100 warnings ($status, truncated: $truncate)',
  async ({ status, count, truncate }) => {
    const warnings = Array.from({ length: 100 }, () => ({ annotation_level: 'warning' }))
    const page6 = [
      { annotation_level: 'failure', message: 'Missing export' },
      ...warnings.slice(0, 19)
    ]
    const page7 = [{ annotation_level: 'failure', message: 'Unknown type' }]
    const pages: Record<string, object[]> = {
      '100:1': warnings,
      '100:2': [...page6, ...page7],
      '20:6': page6,
      '20:7': page7
    }
    vi.mocked(ghExecFileAsync).mockImplementation(async ([, path]) => {
      if (path.endsWith('/check-runs/202')) {
        return {
          stdout: JSON.stringify({ status, output: { annotations_count: count } }),
          stderr: ''
        }
      }
      const params = new URL(path, 'https://api.github.com').searchParams
      const key = `${params.get('per_page')}:${params.get('page') ?? 1}`
      if (truncate && key === '100:2') {
        throw Object.assign(new Error('Output truncated'), { outputTruncated: true })
      }
      return { stdout: JSON.stringify(pages[key] ?? []), stderr: '' }
    })
    const details = await getPRCheckDetails('/repo', { checkRunId: 202 })
    expect(details?.annotations.slice(0, 2)).toMatchObject([
      { annotationLevel: 'failure', message: 'Missing export' },
      { annotationLevel: 'failure', message: 'Unknown type' }
    ])
  }
)

it('keeps the first annotations and the jobs when a later page outlasts its time budget', async () => {
  const budget = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(budget.signal)
  const warnings = Array.from({ length: 100 }, () => ({ annotation_level: 'warning' }))
  const asked: string[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async ([, path], options) => {
    asked.push(path.replace(/^.*\/|\?.*(?=&page=)/g, ''))
    if (path.endsWith('/check-runs/202')) {
      return { stdout: JSON.stringify({ name: 'lint', status: 'completed' }), stderr: '' }
    }
    if (path.endsWith('&page=1')) {
      return { stdout: JSON.stringify(warnings), stderr: '' }
    }
    if (path.includes('/actions/runs/101/jobs')) {
      const jobs = [{ id: 202, name: 'lint', status: 'completed', conclusion: 'success' }]
      return { stdout: JSON.stringify({ jobs }), stderr: '' }
    }
    budget.abort()
    options?.signal?.throwIfAborted()
    return new Promise(() => {})
  })
  try {
    const details = await getPRCheckDetails('/repo', { checkRunId: 202, workflowRunId: 101 })
    expect(details?.name).toBe('lint')
    expect(details?.annotations).toHaveLength(20)
    expect(details?.jobs).toMatchObject([{ id: 202, name: 'lint' }])
    expect(asked).toEqual(['202', 'annotations&page=1', 'jobs?per_page=100', 'annotations&page=2'])
  } finally {
    timeout.mockRestore()
  }
})

async function rerunWithRefusals(refusals: Record<number, string>) {
  vi.mocked(getPRChecksObservation).mockResolvedValueOnce({
    checks: [101, 102, 103].map((workflowRunId) => ({
      name: 'build',
      status: 'completed',
      conclusion: 'failure',
      workflowRunId,
      url: null
    }))
  })
  const asked: number[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const runId = Number(/runs\/(\d+)\/rerun-failed-jobs$/.exec(args[3])?.[1])
    asked.push(runId)
    if (refusals[runId]) {
      throw Object.assign(new Error('gh failed'), { stderr: `gh: ${refusals[runId]}\n` })
    }
    return { stdout: '', stderr: '' }
  })
  return { result: await rerunPRChecks('/repo', 7, { failedOnly: true }), asked }
}

const run = 'https://github.com/acme/widgets/actions/runs/101'
const headA = 'a'.repeat(40)
const headB = 'b'.repeat(40)
const rerunFailed = 'repos/acme/widgets/actions/runs/101/rerun-failed-jobs'

async function rerunWithHeads(
  heads: { headSha: string; expectedHeadSha?: string; failedOnly?: boolean } = {
    headSha: headA,
    expectedHeadSha: headA
  }
) {
  const gh = vi.mocked(ghExecFileAsync).mockClear()
  const result = await rerunPRChecks('/repo', 7, { failedOnly: true, ...heads })
  const posts = gh.mock.calls.flatMap(([args]) => (args.includes('POST') ? [args[3]] : []))
  return { result, posts }
}

function mockCheckAt(
  headSha: string,
  state: 'FAILURE' | 'SUCCESS' | 'PENDING' | null = 'FAILURE',
  targetUrl: string | null = run
) {
  const pageInfo = { hasNextPage: false, endCursor: null }
  const nodes = state ? [{ __typename: 'StatusContext', context: 'build', state, targetUrl }] : []
  const commit = {
    oid: headSha,
    statusCheckRollup: { contexts: { nodes, pageInfo } },
    checkSuites: { nodes: [], pageInfo }
  }
  const pullRequest = { number: 7, headRefOid: headSha, commits: { nodes: [{ commit }] } }
  vi.mocked(ghExecFileAsync).mockResolvedValue({
    stdout: JSON.stringify({ data: { repository: { pullRequest } } }),
    stderr: ''
  })
}

function mockFailedCheckAt(headSha: string) {
  mockCheckAt(headSha, 'FAILURE', run)
}

it('reports a newer commit when the PR moved from A to B regardless of B check status', async () => {
  mockFailedCheckAt(headB)
  expect(await rerunWithHeads()).toEqual({
    result: {
      ok: false,
      errorCode: 'github.checksHeadChanged',
      error:
        'The pull request updated to a newer commit. Review the latest checks before rerunning.'
    },
    posts: []
  })
  expect(
    await rerunWithHeads({ headSha: headA, expectedHeadSha: headA, failedOnly: false })
  ).toMatchObject({ result: { ok: false, errorCode: 'github.checksHeadChanged' }, posts: [] })

  // Queued, passing, or not-yet-reported checks on commit B still indicate a stale head.
  for (const state of ['PENDING', 'SUCCESS', null] as const) {
    mockCheckAt(headB, state, run)
    expect(await rerunWithHeads()).toMatchObject({
      result: { ok: false, errorCode: 'github.checksHeadChanged' },
      posts: []
    })
  }
})

it('reports no checks when the head matches and there are no eligible rerunnable checks', async () => {
  mockCheckAt(headA, 'SUCCESS', run)
  expect(await rerunWithHeads()).toMatchObject({
    result: { ok: false, errorCode: 'github.noFailedChecks' },
    posts: []
  })

  mockCheckAt(headA, 'FAILURE', 'https://ci.example/build/1')
  expect(await rerunWithHeads()).toMatchObject({
    result: { ok: false, errorCode: 'github.noFailedChecks' },
    posts: []
  })
  expect(
    await rerunWithHeads({ headSha: headA, expectedHeadSha: headA, failedOnly: false })
  ).toMatchObject({
    result: { ok: false, errorCode: 'github.noRerunnableChecks' },
    posts: []
  })
})

it('compares the displayed commit with the REST read of the newer PR head', async () => {
  const failedRun = { id: 202, status: 'completed', conclusion: 'failure', html_url: run }
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('POST')) {
      return { stdout: '', stderr: '' }
    }
    if (!args[1].startsWith(`repos/acme/widgets/commits/${headB}/`)) {
      throw new Error('GraphQL unavailable')
    }
    const check_runs = args[1].includes('/check-runs') ? [failedRun] : []
    const body = { total_count: check_runs.length, check_runs, statuses: [], check_suites: [] }
    return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(body)}`, stderr: '' }
  })
  expect(await rerunWithHeads({ headSha: headB, expectedHeadSha: headA })).toMatchObject({
    result: { ok: false, errorCode: 'github.checksHeadChanged' },
    posts: []
  })
  expect(await rerunWithHeads({ headSha: headB, expectedHeadSha: headB })).toEqual({
    result: { ok: true, count: 1 },
    posts: [rerunFailed]
  })
})

it('reruns for an older phone that sends only its worktree HEAD', async () => {
  mockFailedCheckAt(headB)
  expect(await rerunWithHeads({ headSha: headA })).toEqual({
    result: { ok: true, count: 1 },
    posts: [rerunFailed]
  })
})

it('reruns the failed workflow when the displayed and observed heads match', async () => {
  mockFailedCheckAt(headA)
  expect(await rerunWithHeads()).toEqual({ result: { ok: true, count: 1 }, posts: [rerunFailed] })
})

it('reruns failures without an observed head from the gh pr checks fallback', async () => {
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('POST')) {
      return { stdout: '', stderr: '' }
    }
    if (args[0] === 'pr' && args[1] === 'checks') {
      return {
        stdout: JSON.stringify([{ name: 'build', state: 'FAILURE', link: run }]),
        stderr: ''
      }
    }
    throw new Error('GitHub API unavailable')
  })
  expect(await rerunWithHeads()).toEqual({ result: { ok: true, count: 1 }, posts: [rerunFailed] })
})

it('skips only known mismatches before collecting workflow and check run IDs', async () => {
  const failed: PRCheckDetail = {
    name: 'build',
    status: 'completed',
    conclusion: 'failure',
    url: null
  }
  vi.mocked(getPRChecksObservation).mockResolvedValueOnce({
    checks: [
      { ...failed, observedHeadSha: headB, workflowRunId: 100 },
      { ...failed, observedHeadSha: headB, checkRunId: 200 },
      { ...failed, observedHeadSha: headA.toUpperCase(), url: run },
      { ...failed, checkRunId: 201 }
    ]
  })
  vi.mocked(ghExecFileAsync).mockResolvedValue({ stdout: '', stderr: '' })
  expect(await rerunWithHeads()).toEqual({
    result: { ok: true, count: 2 },
    posts: [rerunFailed, 'repos/acme/widgets/check-runs/201/rerequest']
  })
})

it('asks for every failed run after GitHub refuses one, but stops when every run would fail', async () => {
  const running = 'This workflow is already running (HTTP 403)'
  expect(await rerunWithRefusals({ 101: running })).toEqual({
    asked: [101, 102, 103],
    result: {
      ok: false,
      error: 'Could not rerun checks — This workflow is already running (2 reruns already started)'
    }
  })
  expect(await rerunWithRefusals({ 101: running, 102: running, 103: running })).toMatchObject({
    asked: [101, 102, 103],
    result: { ok: false, error: 'Could not rerun checks — This workflow is already running' }
  })
  expect(
    await rerunWithRefusals({ 101: 'Must have admin rights to Repository. (HTTP 403)' })
  ).toMatchObject({ asked: [101], result: { errorCode: 'github.rerunPermissionDenied' } })
  expect(
    await rerunWithRefusals({ 102: 'API rate limit exceeded for user ID 1. (HTTP 403)' })
  ).toMatchObject({ asked: [101, 102], result: { ok: false } })
  expect(await rerunWithRefusals({ 101: 'Not Found (HTTP 404)' })).toMatchObject({
    asked: [101, 102, 103],
    result: { ok: false }
  })
  for (const outage of ['Bad credentials (HTTP 401)', 'Service Unavailable (HTTP 503)']) {
    expect(await rerunWithRefusals({ 101: outage })).toMatchObject({
      asked: [101],
      result: { ok: false }
    })
  }
})

const job = `${run}/job/202`
const readJob = 'GET repos/acme/widgets/actions/jobs/202'
const rerunJob = 'POST repos/acme/widgets/actions/jobs/202/rerun'
const rerequest = 'POST repos/acme/widgets/check-runs/404/rerequest'
const verified = { id: 202, run_id: 101 }

async function requestCheck(
  input: GitHubRerunPRCheckInput,
  response: object | string = verified,
  controller?: AbortController
) {
  const requests: string[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args, options) => {
    const post = args[1] === '-X'
    requests.push(post ? `${args[2]} ${args[3]}` : `GET ${args[1]}`)
    if (controller && options?.signal === controller.signal) {
      controller.abort()
    }
    if (typeof response === 'string' && (!post || requests.length === 1)) {
      throw Object.assign(new Error('gh failed'), { stderr: `gh: ${response}\n` })
    }
    return { stdout: JSON.stringify(response), stderr: '' }
  })
  const result = await rerunPRCheck('/repo', input, undefined, {}, controller?.signal)
  return { requests, result }
}

it.each([
  [{ checkRunId: 202, url: job }, [rerunJob]],
  [{ checkRunId: 404, url: 'https://ci.example/build/202' }, [rerequest]],
  [{ checkRunId: 404, url: null }, [rerequest]],
  [{ checkRunId: 202, workflowRunId: 101 }, [readJob, rerunJob]],
  [{ checkRunId: 202, url: run }, [readJob, rerunJob]],
  [{ url: job }, [readJob, rerunJob]],
  [
    { url: 'https://GITHUB.COM:443/ACME/Widgets/actions/runs/101/job/202/?check_suite_focus=true' },
    [readJob, rerunJob]
  ]
] as const)('targets only the selected check for %j', async (input, requests) => {
  expect(await requestCheck(input)).toEqual({ requests, result: { ok: true, count: 1 } })
})

it.each([
  {},
  { url: run },
  { checkRunId: 0 },
  { checkRunId: Number.MAX_SAFE_INTEGER + 1 },
  { workflowRunId: 0, checkRunId: 202 },
  { workflowRunId: Number.MAX_SAFE_INTEGER + 1, url: job },
  { checkRunId: 303, url: job },
  { workflowRunId: 303, url: job },
  { url: `${run}/job/0` },
  { url: `${run}/job/9007199254740992` },
  { url: 'https://evil.example/?next=/acme/widgets/actions/runs/101/job/202' },
  { url: job.replace('github.com', 'evil.example') },
  { url: job.replace('widgets', 'other') },
  { url: job.replace('https:', 'http:') },
  { url: job.replace('github.com', 'github.com:8443') },
  { checkRunId: 404, url: 'x'.repeat(4097) },
  JSON.parse('{"checkRunId":404,"url":42}')
])('rejects invalid or ambiguous target %#', async (input) => {
  const target: GitHubRerunPRCheckInput = input
  expect(resolveRerunCheckTarget(target, { owner: 'acme', repo: 'widgets' })).toBeNull()
  expect(await requestCheck(target)).toMatchObject({
    requests: [],
    result: { ok: false, errorCode: 'invalidRequest' }
  })
})

it.each([
  { id: 303, run_id: 101 },
  { id: 202, run_id: 303 }
])('refuses mismatched job metadata %j', async (response) => {
  expect(await requestCheck({ url: job }, response)).toMatchObject({
    requests: [readJob],
    result: { ok: false }
  })
})

it('rerequests a reporter only after a confirmed missing job', async () => {
  const input = { checkRunId: 404, workflowRunId: 101, url: run }
  const lookup = 'GET repos/acme/widgets/actions/jobs/404'
  expect(await requestCheck(input, 'Not Found (HTTP 404)')).toEqual({
    requests: [lookup, rerequest],
    result: { ok: true, count: 1 }
  })
  expect(
    await requestCheck(input, 'Must have admin rights to Repository. (HTTP 403)')
  ).toMatchObject({ requests: [lookup], result: { errorCode: 'github.rerunPermissionDenied' } })
  expect(await requestCheck({ url: job }, 'Not Found (HTTP 404)')).toMatchObject({
    requests: [readJob],
    result: { errorCode: 'github.rerunTargetNotFound' }
  })
  expect(await requestCheck({ url: job, checkRunId: 202 }, 'Not Found (HTTP 404)')).toMatchObject({
    requests: [rerunJob],
    result: { errorCode: 'github.rerunTargetNotFound' }
  })
})

it('propagates cancellation during verification even when a job response arrives', async () => {
  await expect(requestCheck({ url: job }, verified, new AbortController())).rejects.toMatchObject({
    name: 'AbortError'
  })
})

it('releases the slot after one rate-limited verification without posting a rerun', async () => {
  vi.mocked(ghExecFileAsync).mockReset()
  const capture = vi.mocked(execFileCaptureToTermination).mockClear()
  capture.mockRejectedValue(
    Object.assign(new Error('gh failed'), { stderr: 'gh: Too Many Requests (HTTP 429)' })
  )
  // With two slots held, hasSpareSlot changes as verification takes and releases the third.
  await Promise.all([acquire(), acquire()])
  try {
    const result = await rerunPRCheck('/repo', { url: job })
    expect(result.ok).toBe(false)
    expect(hasSpareSlot()).toBe(true)
    expect(capture.mock.calls.map(([, args]) => args)).toEqual([
      ['api', 'repos/acme/widgets/actions/jobs/202']
    ])
    expect(vi.mocked(ghExecFileAsync).mock.calls[0][1]).toMatchObject({
      idempotent: false,
      wslUrgent: false
    })
  } finally {
    release()
    release()
  }
})

it.each([
  ['gh: Not Found (HTTP 404)', { checkRunId: 404, workflowRunId: 101 }, 'wsl.exe'],
  ['/bin/sh: 1: gh: not found', { checkRunId: 404 }, 'gh']
] as const)(
  'uses native gh only for a missing WSL executable after %s',
  async (stderr, input, binary) => {
    vi.mocked(ghExecFileAsync).mockReset()
    const capture = vi.mocked(execFileCaptureToTermination).mockReset()
    capture.mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stderr }))
    capture.mockResolvedValue({ stdout: '', stderr: '', stdoutTruncated: false })
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const resolve = vi
      .spyOn(routing, 'resolveCommandAsync')
      .mockImplementation(async (_, args) => ({
        binary: 'wsl.exe',
        args,
        cwd: undefined,
        wsl: { distro: 'Ubuntu', linuxPath: '/repo' },
        wslMode: 'login-shell'
      }))
    try {
      const result = await rerunPRCheck('/repo', input)
      const post = ['api', '-X', 'POST', 'repos/acme/widgets/check-runs/404/rerequest']
      expect(capture.mock.calls.map(([file, args]) => [file, args])).toEqual([
        [
          'wsl.exe',
          'workflowRunId' in input ? ['api', 'repos/acme/widgets/actions/jobs/404'] : post
        ],
        [binary, post]
      ])
      expect(result).toEqual({ ok: true, count: 1 })
    } finally {
      resolve.mockRestore()
      platform.mockRestore()
    }
  }
)
