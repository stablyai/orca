// A GitLab reviewer search is the user's tap, so its read may start the project's stopped WSL distro;
// a later re-read of that list (refocus, reconnect) must stay passive (E9).
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryKey } from '../../../../query/host-query-key'
import {
  gitlabAssignableUsersQuery,
  gitlabReviewerSearchOpenKey
} from '../mobile-gitlab-mr-queries'
import { takeUserOpen } from '../../../../query/user-open-intent'
import { useReviewerPeople, type ReviewerPeople } from './use-reviewer-people'

type Client = ReturnType<typeof createFakeRpcClient>
const request = {}
const worktreeId = 'repo-1::C:\\src\\app'
let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

function sentWake(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wakeWslDistro' in params &&
    params.wakeWslDistro === true
  )
}

let people: ReviewerPeople | null = null

function Sheet({ client, search }: { client: Client | null; search: boolean }) {
  people = useReviewerPeople({
    provider: 'gitlab',
    hostId: 'h',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements the request surface the query uses.
    client: client as never,
    worktreeId,
    prRepo: null,
    request,
    search
  })
  return null
}

it('wakes for the read a search starts, and not for a later re-read', async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const render = (search: boolean) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Sheet, { client, search })
    )
  await act(async () => {
    renderer = create(render(false))
  })
  expect(client.requests).toEqual([])

  await act(async () => renderer!.update(render(true)))
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  expect(client.requests[0]!.method).toBe('gitlab.listAssignableUsers')
  expect(sentWake(client.requests[0]!.args[1])).toBe(true)
  await act(async () =>
    client.requests[0]!.resolve({ id: '1', ok: true, result: [], _meta: { runtimeId: 'r' } })
  )
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))

  await act(async () => void queryClient.refetchQueries())
  await vi.waitFor(() => expect(client.requests[1]).toBeDefined())
  expect(sentWake(client.requests[1]!.args[1])).toBe(false)
})

it("ends a search's open that read nothing, so an immediate re-read stays passive", async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    hostQueryKey(
      'h',
      gitlabAssignableUsersQuery.family,
      { exec: 'local', worktree: worktreeId },
      {}
    ),
    []
  )
  const render = (search: boolean) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Sheet, { client, search })
    )
  await act(async () => {
    renderer = create(render(false))
  })
  await act(async () => renderer!.update(render(true)))
  expect(client.requests).toEqual([])

  await act(async () => void queryClient.refetchQueries())
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  expect(sentWake(client.requests[0]!.args[1])).toBe(false)
})

it("wakes only the read the sheet's Retry starts after a refusal", async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const render = (search: boolean) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Sheet, { client, search })
    )
  await act(async () => {
    renderer = create(render(true))
  })
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  const refusal =
    "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
  await act(async () =>
    client.requests[0]!.resolve({
      id: '1',
      ok: false,
      error: { code: 'runtime_error', message: refusal }
    })
  )
  await vi.waitFor(() => expect(people?.error).not.toBeNull())

  await act(async () => people!.retry())
  await vi.waitFor(() => expect(client.requests[1]).toBeDefined())
  expect(sentWake(client.requests[1]!.args[1])).toBe(true)
  await act(async () =>
    client.requests[1]!.resolve({ id: '2', ok: true, result: [], _meta: { runtimeId: 'r' } })
  )
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))

  await act(async () => void queryClient.refetchQueries())
  await vi.waitFor(() => expect(client.requests[2]).toBeDefined())
  expect(sentWake(client.requests[2]!.args[1])).toBe(false)
})

it('leaves no open for a reconnect read to take when Retry has no client', async () => {
  const client = createFakeRpcClient()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const render = (current: Client | null) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(Sheet, { client: current, search: true })
    )
  await act(async () => {
    renderer = create(render(client))
  })
  await vi.waitFor(() => expect(client.requests[0]).toBeDefined())
  const refusal =
    "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
  await act(async () =>
    client.requests[0]!.resolve({
      id: '1',
      ok: false,
      error: { code: 'runtime_error', message: refusal }
    })
  )
  await vi.waitFor(() => expect(people?.error).toEqual({ message: refusal }))
  await act(async () => renderer!.update(render(null)))

  await act(async () => people!.retry())

  expect(takeUserOpen(gitlabReviewerSearchOpenKey(worktreeId))).toBe(false)
  expect(people?.error).toEqual({ message: refusal })
})
