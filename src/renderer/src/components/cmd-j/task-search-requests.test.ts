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
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { createCmdJTaskSearchRequests } from './task-search-requests'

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
        const repoId = (params as { repo: string }).repo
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
      settings: { visibleTaskProviders: ['github'] } as GlobalSettings,
      accountBackedTaskSourceHostId: 'local',
      filter: { hostIds: [], repoIds: [] } as never,
      hostLabels: new Map(),
      unreachableHostIds: new Set(['runtime:down']),
      signal
    })

  const first = new AbortController()
  const requests = search(first.signal)
  expect(requests.map((request) => request.id)).toEqual([
    'github:local:local-repo',
    ...HUNG.map((r) => `github:runtime:hung:${r.id}`)
  ])
  const [local, ...hung] = requests.map((request) => request.run())
  await expect(local).resolves.toEqual([
    expect.objectContaining({ identifier: '#1', hostLabel: 'local' })
  ])
  await vi.waitFor(() => expect(openRemoteCalls.size).toBe(4))
  // Each open call holds one of the 8 app-wide provider slots.
  expect(callRuntimeRpc).toHaveBeenCalledTimes(4)

  first.abort()
  await Promise.allSettled(hung)
  await vi.advanceTimersByTimeAsync(0)
  expect(openRemoteCalls.size).toBe(0)
  expect(await freeProviderSlots()).toBe(8)
})
