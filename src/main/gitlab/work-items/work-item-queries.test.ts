import { beforeEach, expect, it, vi } from 'vitest'

const glab = vi.hoisted(() => ({
  apiWithHeaders: vi.fn(),
  execFile: vi.fn()
}))

vi.mock('../projects/gitlab-known-host-probe', () => ({
  getGlabKnownHosts: async () => ['gitlab.example.com']
}))
vi.mock('../projects/gitlab-project-ref-resolution', () => ({
  getProjectRef: async () => ({ host: 'gitlab.example.com', path: 'acme/app' }),
  glabHostnameArgs: () => ['--hostname', 'gitlab.example.com'],
  glabRepoExecOptions: () => ({})
}))
vi.mock('../issues/gitlab-issue-source-resolution', () => ({
  resolveIssueSource: async () => ({
    source: { host: 'gitlab.example.com', path: 'acme/app' }
  })
}))
vi.mock('../requests/glab-request-admission', () => ({
  acquire: async () => {},
  release: () => {},
  glabApiWithHeaders: glab.apiWithHeaders
}))
vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: glab.execFile
}))

import type { ClassifiedError } from '../../../shared/errors/classified-error'
import type { MRListState } from '../../../shared/gitlab/gitlab-types'
import { listTodos, listWorkItems } from './work-item-queries'
import { wslDistroStoppedMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const RAW_MR = {
  iid: 12,
  title: 'Ship search fix',
  state: 'opened',
  web_url: 'https://gitlab.example.com/acme/app/-/merge_requests/12',
  updated_at: '2026-04-02T10:00:00Z',
  source_branch: 'fix/search',
  target_branch: 'main'
}

const RAW_ISSUE = {
  iid: 7,
  title: 'Search returns empty',
  state: 'opened',
  web_url: 'https://gitlab.example.com/acme/app/-/issues/7',
  updated_at: '2026-04-03T10:00:00Z'
}

const FORBIDDEN = 'glab: HTTP 403 Forbidden'
const NOT_FOUND = 'glab: HTTP 404 Not Found'
const UNAUTHORIZED = 'glab: HTTP 401 Unauthorized'
const RATE_LIMITED = 'glab: HTTP 429 Too Many Requests'
const TIMEOUT = 'dial tcp: i/o timeout'

beforeEach(() => {
  glab.apiWithHeaders.mockReset()
  glab.execFile.mockReset()
})

type FailureCase = {
  state: MRListState
  mrFailure: string | null
  issueFailure: string | null
  error: ClassifiedError['type'] | undefined
  items: number
}

const CASES: FailureCase[] = [
  { state: 'opened', mrFailure: null, issueFailure: FORBIDDEN, error: undefined, items: 1 },
  { state: 'opened', mrFailure: NOT_FOUND, issueFailure: null, error: undefined, items: 1 },
  {
    state: 'opened',
    mrFailure: null,
    issueFailure: UNAUTHORIZED,
    error: 'permission_denied',
    items: 1
  },
  { state: 'opened', mrFailure: null, issueFailure: RATE_LIMITED, error: 'rate_limited', items: 1 },
  { state: 'opened', mrFailure: null, issueFailure: TIMEOUT, error: 'network_error', items: 1 },
  {
    state: 'opened',
    mrFailure: FORBIDDEN,
    issueFailure: FORBIDDEN,
    error: 'permission_denied',
    items: 0
  },
  {
    state: 'merged',
    mrFailure: FORBIDDEN,
    issueFailure: null,
    error: 'permission_denied',
    items: 0
  }
]

it.each(CASES)(
  'suppresses only a one-sided disabled-feature failure ($state, MR: $mrFailure, issues: $issueFailure)',
  async ({ state, mrFailure, issueFailure, error, items }) => {
    if (mrFailure) {
      glab.apiWithHeaders.mockRejectedValue(new Error(mrFailure))
    } else {
      glab.apiWithHeaders.mockResolvedValue({
        body: JSON.stringify([RAW_MR]),
        headers: { 'x-total': '1', 'x-total-pages': '1' }
      })
    }
    if (issueFailure) {
      glab.execFile.mockRejectedValue(new Error(issueFailure))
    } else {
      glab.execFile.mockResolvedValue({ stdout: JSON.stringify([RAW_ISSUE]) })
    }

    const result = await listWorkItems('/work/app', state)
    expect(result.error?.type).toBe(error)
    expect(result.items).toHaveLength(items)
  }
)

it('fails a todos read glab could not make, rather than reporting no todos', async () => {
  const stopped = new Error(wslDistroStoppedMessage('Ubuntu', false))
  glab.execFile.mockRejectedValueOnce(stopped)
  await expect(listTodos('C:\\src\\app')).rejects.toBe(stopped)

  glab.execFile.mockRejectedValueOnce(new Error(RATE_LIMITED))
  await expect(listTodos('C:\\src\\app')).rejects.toBeInstanceOf(Error)

  glab.execFile.mockRejectedValueOnce(new Error(UNAUTHORIZED))
  await expect(listTodos('C:\\src\\app')).resolves.toEqual([])
})

it('reads an error body glab printed with exit 0 as that error, so a 401 still means no todos', async () => {
  glab.execFile.mockResolvedValueOnce({ stdout: '{"message":"401 Unauthorized"}', stderr: '' })
  await expect(listTodos('C:\\src\\app')).resolves.toEqual([])
})
