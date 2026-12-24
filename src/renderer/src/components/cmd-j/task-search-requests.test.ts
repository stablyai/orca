import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  acquireProviderRequestSlot,
  releaseProviderRequestSlot
} from '@/store/github/requests/request-coordination'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
import { EMPTY_PALETTE_FILTER } from './palette-filter'
import { createCmdJTaskSearchRequests } from './task-search-requests'
import { makeCmdJTaskSearchResult } from './task-search-results'
import { taskResultHostLabel, taskSourceFailureRows } from './task-source-host-label'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'

vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: vi.fn(() => 'darwin')
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCall>()),
  callRuntimeRpc: vi.fn()
}))

const initial = useAppStore.getState()
const repo = (id: string, executionHostId: ExecutionHostId): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git',
  executionHostId
})
const LOCAL = repo('local-repo', 'local')
const HUNG = ['a', 'b', 'c', 'd'].map((id) => repo(`hung-${id}`, 'runtime:hung'))
const DOWN = repo('down-repo', 'runtime:down')
const ROW = {
  id: 'issue-1',
  type: 'issue' as const,
  number: 1,
  title: 'Widget breaks',
  state: 'open' as const,
  url: 'https://github.com/me/widgets/issues/1',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null
}

afterEach(() => {
  vi.mocked(getRendererAppPlatform).mockReturnValue('darwin')
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

/** Provider slots a new request could take right now, out of the app-wide 8. Call once: a blocked try stays queued. */
async function freeProviderSlots(): Promise<number> {
  let free = 0
  for (let i = 0; i < 8; i += 1) {
    const acquired = await Promise.race([
      acquireProviderRequestSlot().then(() => true),
      Promise.resolve().then(() => false)
    ])
    if (!acquired) {
      break
    }
    free += 1
  }
  for (let i = 0; i < free; i += 1) {
    releaseProviderRequestSlot()
  }
  return free
}

it('a hung host neither delays healthy rows nor keeps its requests once the query changes', async () => {
  vi.useFakeTimers()
  const openRemoteCalls = new Set<string>()
  vi.mocked(callRuntimeRpc).mockImplementation(
    (_target, _method, params, options) =>
      new Promise((_resolve, reject) => {
        const repoId =
          params && typeof params === 'object' && 'repo' in params ? String(params.repo) : ''
        openRemoteCalls.add(repoId)
        options?.signal?.addEventListener('abort', () => {
          openRemoteCalls.delete(repoId)
          reject(new Error('aborted'))
        })
      })
  )
  vi.stubGlobal('window', {
    api: { gh: { listWorkItems: vi.fn(async () => ({ items: [ROW], sources: {} })) } }
  })
  useAppStore.setState({ repos: [LOCAL, ...HUNG, DOWN] })
  const search = (signal: AbortSignal) =>
    createCmdJTaskSearchRequests({
      query: 'widget',
      repos: [LOCAL, ...HUNG, DOWN],
      settings: { ...getDefaultSettings('/home/test'), visibleTaskProviders: ['github'] },
      accountBackedTaskSourceHostId: 'local',
      filter: EMPTY_PALETTE_FILTER,
      hostLabels: new Map(),
      unreachableHostIds: new Set(['runtime:down']),
      signal
    })

  // A weaker same-key fetch (no requireComplete) is already pending for the first hung repo.
  const weaker = new AbortController()
  const weakerFetch = useAppStore
    .getState()
    .fetchWorkItems(HUNG[0].id, HUNG[0].path, 12, 'is:issue is:open widget', {
      sourceContext: getTaskPageRepoSourceContext(HUNG[0], 'github'),
      signal: weaker.signal
    })
  const first = new AbortController()
  const requests = search(first.signal)
  expect(requests.map((request) => request.id)).toEqual([
    'github:local:local-repo',
    ...HUNG.map((r) => `github:runtime:hung:${r.id}`),
    'github:runtime:down:down-repo'
  ])
  const [local, ...remote] = requests.map((request) => request.run())
  const hung = remote.slice(0, HUNG.length)
  await expect(local).resolves.toEqual([
    expect.objectContaining({ identifier: '#1', hostLabel: 'local' })
  ])
  // A known-unreachable host still reports a failure, but is never dialled.
  await expect(remote.at(-1)).rejects.toThrow()
  await vi.waitFor(() => expect(openRemoteCalls.size).toBe(4))
  // Each open call holds one of the 8 app-wide provider slots.
  expect(callRuntimeRpc).toHaveBeenCalledTimes(4)

  first.abort()
  await Promise.allSettled(hung)
  await vi.advanceTimersByTimeAsync(0)
  // The upgrading search left without waiting for the weaker fetch, which still runs for its caller.
  expect([...openRemoteCalls]).toEqual([HUNG[0].id])
  weaker.abort()
  await weakerFetch
  await vi.advanceTimersByTimeAsync(0)
  expect(openRemoteCalls.size).toBe(0)
  expect(await freeProviderSlots()).toBe(8)
})

it('names a local repo inside WSL by its distro, not the Windows host it is listed under', () => {
  vi.mocked(getRendererAppPlatform).mockReturnValue('win32')
  const wsl = { ...repo('wsl-repo', 'local'), path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' }
  const drive = { ...repo('drive-repo', 'local'), path: 'C:\\src\\app' }
  useAppStore.setState({ repos: [wsl, drive] })
  const requests = createCmdJTaskSearchRequests({
    query: 'widget',
    repos: [wsl, drive],
    settings: { ...getDefaultSettings('/home/test'), visibleTaskProviders: ['github'] },
    accountBackedTaskSourceHostId: 'local',
    filter: EMPTY_PALETTE_FILTER,
    hostLabels: new Map([['local', 'local host']]),
    unreachableHostIds: new Set(),
    signal: new AbortController().signal
  })

  expect(requests.map((request) => [request.id, request.hostLabel])).toEqual([
    ['github:local:wsl-repo', 'Ubuntu'],
    ['github:local:drive-repo', 'local host']
  ])

  const failures = [
    { repoPath: '\\\\wsl$\\ubuntu\\home\\me\\a', hostId: 'local' },
    { repoPath: wsl.path, hostId: 'local' },
    { repoPath: '/home/me/app', hostId: 'ssh:box' },
    { repoPath: drive.path, hostId: 'local' }
  ].map((failure) => ({ ...failure, provider: 'github', hostLabel: failure.hostId }))
  const rows = taskSourceFailureRows(failures, new Map([['ssh:box', 'Ubuntu']]))
  expect(rows.map(({ provider, hostId, distro }) => [provider, hostId, distro])).toEqual([
    ['github', 'local', 'ubuntu'],
    ['github', 'ssh:box', null],
    ['github', 'local', null]
  ])
})

it('names a WSL repo result by its distro, but not an account result whose initial repo is in WSL', async () => {
  vi.mocked(getRendererAppPlatform).mockReturnValue('win32')
  vi.stubGlobal('window', {
    api: { gh: { listWorkItems: vi.fn(async () => ({ items: [ROW], sources: {} })) } }
  })
  const wsl = { ...repo('wsl-repo', 'local'), path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' }
  useAppStore.setState({ repos: [wsl] })
  const hostLabels = new Map([['local', 'local host']])
  const [github] = createCmdJTaskSearchRequests({
    query: 'widget',
    repos: [wsl],
    settings: { ...getDefaultSettings('/home/test'), visibleTaskProviders: ['github'] },
    accountBackedTaskSourceHostId: 'local',
    filter: EMPTY_PALETTE_FILTER,
    hostLabels,
    unreachableHostIds: new Set(),
    signal: new AbortController().signal
  })
  const [githubResult] = await github!.run()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a result reads.
  const issue = {
    key: 'APP-1',
    title: 'Widget',
    url: 'https://jira/APP-1',
    status: { name: 'Open' }
  } as JiraIssue
  const jiraResult = makeCmdJTaskSearchResult(
    { provider: 'jira', issue },
    { ...githubResult!.sourceContext, provider: 'jira' },
    wsl.id,
    'local host'
  )

  expect(taskResultHostLabel(githubResult!, hostLabels)).toBe('Ubuntu')
  expect(taskResultHostLabel(jiraResult, hostLabels)).toBe('local host')
})
