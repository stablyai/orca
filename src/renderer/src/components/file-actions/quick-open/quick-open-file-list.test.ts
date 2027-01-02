// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { QUICK_OPEN_LISTING_MAX_RESULTS } from '#shared/quick-open/quick-open-listing-limits'
import { QUICK_OPEN_SEARCH_VERSION } from '#shared/quick-open/quick-open-path-search'
import { useRuntimeFileListForWorktree } from './quick-open-file-list'

const ENV_ID = 'env-quick-open'
const REPO_ID = 'repo-quick-open'
const WORKTREE_ID = `${REPO_ID}::/remote/repo`
const WORKTREE_PATH = '/remote/repo'
const META = { runtimeId: 'remote-runtime' }

type RpcRequest = { method: string; params?: unknown }

const ok = (result: unknown): unknown => ({ id: 'rpc', ok: true, result, _meta: META })

const initialStoreSnapshot = {
  repos: useAppStore.getState().repos,
  worktreesByRepo: useAppStore.getState().worktreesByRepo,
  settings: useAppStore.getState().settings
}

function seedRemoteWorktree(): void {
  useAppStore.setState({
    repos: [
      {
        id: REPO_ID,
        path: WORKTREE_PATH,
        displayName: 'repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: `runtime:${ENV_ID}`
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: WORKTREE_PATH,
          head: 'abc123',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          runtimeOwnerEnvironmentId: ENV_ID
        }
      ]
    }
  })
}

const runtimeCall = vi.fn<(args: RpcRequest) => Promise<unknown>>()

beforeEach(() => {
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
  runtimeCall.mockReset()
  Object.assign(window, {
    api: {
      runtimeEnvironments: {
        call: (args: RpcRequest) => {
          if (args.method === 'status.get') {
            return Promise.resolve(
              ok({
                runtimeId: 'remote-runtime',
                runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
                capabilities: []
              })
            )
          }
          return runtimeCall(args)
        },
        subscribe: (
          args: RpcRequest,
          callbacks: {
            onResponse: (response: unknown) => void
            onError: (error: { message: string }) => void
          }
        ) => {
          void runtimeCall(args).then(
            (response) => callbacks.onResponse(response),
            (error: unknown) =>
              callbacks.onError({
                message: error instanceof Error ? error.message : String(error)
              })
          )
          return Promise.resolve({ unsubscribe: () => undefined })
        },
        cancelSubscription: vi.fn().mockResolvedValue(undefined)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(initialStoreSnapshot)
  Reflect.deleteProperty(window, 'api')
})

it('filters a complete remote list locally, still asks the host when cut, empty, or failed, and surfaces host search errors without a loaded fallback', async () => {
  vi.useFakeTimers()
  seedRemoteWorktree()

  // 16,200 paths of 257 JSON bytes each -> 4,163,401 B (< 20,001 files, ~26 KiB below the 4 MiB - 4 KiB RPC budget).
  const longDir = 'd'.repeat(240)
  const byteCutFiles = Array.from(
    { length: 16_200 },
    (_, index) => `${longDir}/file-${String(index).padStart(5, '0')}.ts`
  )
  expect(byteCutFiles.length).toBeLessThan(QUICK_OPEN_LISTING_MAX_RESULTS)

  const missingFile = 'src/missing-past-byte-cap.ts'
  let listedFiles: string[] | Error = ['src/alpha.ts', 'src/beta.ts']
  let searchError: Error | null = null
  const searchQueries: string[] = []
  let listCalls = 0

  runtimeCall.mockImplementation(({ method, params }: RpcRequest) => {
    if (method === 'files.listAll') {
      listCalls += 1
      return listedFiles instanceof Error
        ? Promise.reject(listedFiles)
        : Promise.resolve(ok(listedFiles))
    }
    if (method === 'files.searchPaths') {
      const rawQuery =
        typeof params === 'object' && params !== null && 'query' in params ? params.query : ''
      const query = String(rawQuery ?? '')
      searchQueries.push(query)
      if (searchError) {
        return Promise.reject(searchError)
      }
      const match =
        query === 'missing-past-byte-cap'
          ? { relativePath: missingFile, basename: 'missing-past-byte-cap.ts', kind: 'text' }
          : query === 'bet'
            ? { relativePath: 'src/beta.ts', basename: 'beta.ts', kind: 'text' }
            : null
      return Promise.resolve(
        ok({
          worktree: WORKTREE_ID,
          rootPath: WORKTREE_PATH,
          files: match ? [match] : [],
          totalCount: match ? 1 : 0,
          quickOpenSearchVersion: QUICK_OPEN_SEARCH_VERSION,
          truncated: false
        })
      )
    }
    return Promise.reject(new Error(`Unexpected RPC ${method}`))
  })

  // 1. Complete remote list: typing filters locally with zero host search RPCs.
  const complete = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(complete.result.current.files).toEqual(['src/alpha.ts', 'src/beta.ts'])
  expect(complete.result.current.truncated).toBe(false)

  complete.rerender({ query: 'bet' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250)
  })
  expect(complete.result.current.files).toEqual(['src/alpha.ts', 'src/beta.ts'])
  expect(searchQueries).toEqual([])
  expect(listCalls).toBe(1)
  complete.unmount()

  // 2. Byte-cut remote list (< 20,001 files): still searches the host and finds the omitted file.
  listedFiles = byteCutFiles
  const byteCut = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(byteCut.result.current.truncated).toBe(true)

  byteCut.rerender({ query: 'missing-past-byte-cap' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(searchQueries).toEqual(['missing-past-byte-cap'])
  expect(byteCut.result.current.hostSearch?.matches).toEqual([missingFile])
  expect(byteCut.result.current.hostSearch?.pending).toBe(false)

  // Cut list with entries keeps its own listing and truncation notice when host search fails.
  searchError = new Error('search timed out')
  byteCut.rerender({ query: 'file-00001' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(byteCut.result.current.loadError).toBeNull()
  expect(byteCut.result.current.files).toEqual(byteCutFiles)
  expect(byteCut.result.current.truncated).toBe(true)
  searchError = null
  byteCut.unmount()

  // 3. Failed remote list: shows the list error with nothing typed, but typed text still finds files via host search.
  listedFiles = new Error('rg list timed out')
  searchQueries.length = 0
  const failedList = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(failedList.result.current.loadError).toBe('rg list timed out')

  failedList.rerender({ query: 'bet' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(searchQueries).toEqual(['bet'])
  expect(failedList.result.current.loadError).toBeNull()
  expect(failedList.result.current.hostSearch?.matches).toEqual(['src/beta.ts'])
  expect(failedList.result.current.hostSearch?.pending).toBe(false)

  failedList.rerender({ query: '' })
  expect(failedList.result.current.loadError).toBe('rg list timed out')
  failedList.unmount()

  // 4. Both list and host search fail: newer search error wins while typed, list error returns when cleared.
  searchError = new Error('search timed out')
  searchQueries.length = 0
  const bothFail = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  bothFail.rerender({ query: 'bet' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(searchQueries).toEqual(['bet'])
  expect(bothFail.result.current.loadError).toBe('search timed out')
  expect(bothFail.result.current.hostSearch?.matches).toEqual([])
  expect(bothFail.result.current.hostSearch?.pending).toBe(false)
  expect(bothFail.result.current.truncated).toBe(false)

  // Clearing and retyping the same query starts a fresh pending search without the old failure.
  bothFail.rerender({ query: '' })
  expect(bothFail.result.current.loadError).toBe('rg list timed out')
  searchError = null
  bothFail.rerender({ query: 'bet' })
  expect(bothFail.result.current.hostSearch?.pending).toBe(true)
  expect(bothFail.result.current.hostSearch?.error).toBeUndefined()
  expect(bothFail.result.current.loadError).toBeNull()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(searchQueries).toEqual(['bet', 'bet'])
  expect(bothFail.result.current.hostSearch?.pending).toBe(false)
  expect(bothFail.result.current.hostSearch?.error).toBeNull()
  expect(bothFail.result.current.hostSearch?.matches).toEqual(['src/beta.ts'])
  expect(bothFail.result.current.loadError).toBeNull()
  bothFail.unmount()

  // 5. Empty remote list (e.g. SSH project) + failing host search shows the search error and clears it on new text, empty field, or good search.
  listedFiles = []
  searchError = new Error('ssh search failed')
  searchQueries.length = 0
  const emptyList = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(emptyList.result.current.files).toEqual([])
  expect(emptyList.result.current.loadError).toBeNull()

  emptyList.rerender({ query: 'bet' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(searchQueries).toEqual(['bet'])
  expect(emptyList.result.current.loadError).toBe('ssh search failed')
  expect(emptyList.result.current.truncated).toBe(false)

  // Typing different text clears the old search error while the new search runs.
  emptyList.rerender({ query: 'alp' })
  expect(emptyList.result.current.hostSearch?.pending).toBe(true)
  expect(emptyList.result.current.loadError).toBeNull()

  // Settling as failed again, then clearing the field removes the error.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(emptyList.result.current.loadError).toBe('ssh search failed')
  emptyList.rerender({ query: '' })
  expect(emptyList.result.current.loadError).toBeNull()
  expect(emptyList.result.current.truncated).toBe(false)

  // Next good search clears the error and returns host matches.
  searchError = null
  emptyList.rerender({ query: 'bet' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(emptyList.result.current.loadError).toBeNull()
  expect(emptyList.result.current.hostSearch?.matches).toEqual(['src/beta.ts'])
  expect(emptyList.result.current.truncated).toBe(false)
})

it('surfaces a failed remote host search on a capped listing when nothing in the loaded part matches', async () => {
  vi.useFakeTimers()
  seedRemoteWorktree()

  const cappedFiles = Array.from(
    { length: QUICK_OPEN_LISTING_MAX_RESULTS },
    (_, index) => `src/file-${String(index).padStart(5, '0')}.ts`
  )
  const missingFile = 'src/only-past-cap.ts'
  let searchError: Error | null = new Error('search timed out')

  runtimeCall.mockImplementation(({ method, params }: RpcRequest) => {
    if (method === 'files.listAll') {
      return Promise.resolve(ok(cappedFiles))
    }
    if (method === 'files.searchPaths') {
      if (searchError) {
        return Promise.reject(searchError)
      }
      const rawQuery =
        typeof params === 'object' && params !== null && 'query' in params ? params.query : ''
      const match =
        String(rawQuery ?? '') === 'only-past-cap'
          ? { relativePath: missingFile, basename: 'only-past-cap.ts', kind: 'text' }
          : null
      return Promise.resolve(
        ok({
          worktree: WORKTREE_ID,
          rootPath: WORKTREE_PATH,
          files: match ? [match] : [],
          totalCount: match ? 1 : 0,
          quickOpenSearchVersion: QUICK_OPEN_SEARCH_VERSION,
          truncated: false
        })
      )
    }
    return Promise.reject(new Error(`Unexpected RPC ${method}`))
  })

  const view = renderHook(
    ({ query }) =>
      useRuntimeFileListForWorktree({
        enabled: true,
        worktreeId: WORKTREE_ID,
        query,
        whenCapped: 'search-host'
      }),
    { initialProps: { query: '' } }
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(view.result.current.truncated).toBe(true)

  // Nothing in the loaded part matches and host search fails: surface the error instead of a false empty state.
  view.rerender({ query: 'only-past-cap' })
  expect(view.result.current.hostSearch?.pending).toBe(true)
  expect(view.result.current.loadError).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(view.result.current.loadError).toBe('search timed out')
  expect(view.result.current.truncated).toBe(false)

  // Typing a newer query clears the old error while the new search is pending.
  view.rerender({ query: 'other-missing' })
  expect(view.result.current.hostSearch?.pending).toBe(true)
  expect(view.result.current.loadError).toBeNull()

  // A query that matches the loaded part keeps its local results and truncation notice even when host search fails.
  view.rerender({ query: 'file-00001' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(view.result.current.loadError).toBeNull()
  expect(view.result.current.truncated).toBe(true)

  // A git-diff prefixed path matching a loaded file also stays on the loaded result.
  view.rerender({ query: 'a/src/file-00001.ts' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(view.result.current.loadError).toBeNull()
  expect(view.result.current.truncated).toBe(true)

  // Clearing the query clears the error, and a later successful search returns host matches.
  view.rerender({ query: 'only-past-cap' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(view.result.current.loadError).toBe('search timed out')
  view.rerender({ query: '' })
  expect(view.result.current.loadError).toBeNull()
  expect(view.result.current.truncated).toBe(true)

  searchError = null
  view.rerender({ query: 'only-past-cap' })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(view.result.current.loadError).toBeNull()
  expect(view.result.current.hostSearch?.matches).toEqual([missingFile])
  expect(view.result.current.truncated).toBe(false)
})
