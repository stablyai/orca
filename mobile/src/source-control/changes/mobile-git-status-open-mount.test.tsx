// An open noted for Changes belongs to the mount it opened: when that mount finds fresh rows and
// reads nothing, a refocus moments later must not start a stopped WSL distro with it (E9).
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useHostQuery } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import { noteUserOpen, useUserOpenRead } from '../../query/user-open-intent'
import { gitStatusOpenKey, gitStatusQuery, type GitStatusRead } from './mobile-git-status-query'

const worktreeId = 'repo-1::C:\\src\\app'
const target: HostQueryTarget = { exec: 'local', worktree: worktreeId }
const shown: GitStatusRead = { kind: 'unavailable' }
let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
  vi.useRealTimers()
})

function sentWake(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wakeWslDistro' in params &&
    params.wakeWslDistro === true
  )
}

function Changes({ client }: { client: ReturnType<typeof createFakeRpcClient> }) {
  useHostQuery(gitStatusQuery, { hostId: 'h', client }, target, {})
  useUserOpenRead(gitStatusOpenKey(worktreeId), true)
  return null
}

async function mount(queryClient: QueryClient, client: ReturnType<typeof createFakeRpcClient>) {
  await act(async () => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Changes, { client })
      )
    )
  })
}

it('the read an open causes wakes', async () => {
  const client = createFakeRpcClient()
  noteUserOpen(gitStatusOpenKey(worktreeId))
  await mount(new QueryClient(), client)
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  expect(sentWake(client.requests[0]!.args[1])).toBe(true)
})

it('an open over a fresh copy, then a refocus five seconds later, stays passive', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const client = createFakeRpcClient()
  const queryClient = new QueryClient()
  queryClient.setQueryData(hostQueryKey('h', gitStatusQuery.family, target, {}), shown)

  noteUserOpen(gitStatusOpenKey(worktreeId))
  await mount(queryClient, client)
  expect(client.requests).toEqual([])

  // Past the 3 s staleTime, inside the open's 10 s window: only the mount ending the open keeps it passive.
  vi.setSystemTime(Date.now() + 5_000)
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  expect(sentWake(client.requests[0]!.args[1])).toBe(false)
})
