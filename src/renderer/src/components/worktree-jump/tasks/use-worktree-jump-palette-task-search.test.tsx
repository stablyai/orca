// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { EMPTY_PALETTE_FILTER } from '../../cmd-j/palette-filter'
import type { CmdJTaskSearchRequest } from '../../cmd-j/task-search-requests'
import type { CmdJTaskSearchResult } from '../../cmd-j/task-search-results'
import { useWorktreeJumpPaletteTaskSearch } from './use-worktree-jump-palette-task-search'

const { createRequests } = vi.hoisted(() => ({ createRequests: vi.fn() }))
vi.mock('../../cmd-j/task-search-requests', () => ({
  createCmdJTaskSearchRequests: createRequests
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const row = (id: string): CmdJTaskSearchResult =>
  ({
    id,
    title: id,
    task: { provider: 'gitlab' },
    sourceContext: { hostId: 'runtime:ok' }
  }) as never

it('a never-answering host listed first holds neither healthy rows nor a failed host’s Retry', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const runs = new Map<string, number>()
  const request = (
    hostId: 'runtime:hung' | 'runtime:ok' | 'runtime:down',
    id: string,
    run: () => Promise<CmdJTaskSearchResult[]>
  ): CmdJTaskSearchRequest => ({
    id,
    provider: 'gitlab',
    hostId,
    hostLabel: hostId.slice('runtime:'.length),
    run: () => {
      runs.set(hostId, (runs.get(hostId) ?? 0) + 1)
      return run()
    }
  })
  createRequests.mockImplementation(() => [
    ...['a', 'b', 'c', 'd', 'e'].map((id) =>
      request('runtime:hung', `hung-${id}`, () => new Promise(() => {}))
    ),
    request('runtime:ok', 'ok-a', async () => [row('ok-a')]),
    request('runtime:ok', 'ok-b', async () => [row('ok-b')]),
    request('runtime:down', 'down', async () => {
      throw new Error('unreachable')
    })
  ])
  const { result } = renderHook(
    () =>
      useWorktreeJumpPaletteTaskSearch({
        visible: true,
        query: 'widget',
        repos: [],
        settings: null,
        runtimeStatusByEnvironmentId: new Map(),
        filter: EMPTY_PALETTE_FILTER,
        hostOptions: [],
        filterModel: {} as never,
        defaultHostId: 'local'
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <TranslationScopeProvider>{children}</TranslationScopeProvider>
      )
    }
  )

  await act(() => vi.advanceTimersByTimeAsync(1_000))

  expect(result.current.taskItems.map((item) => item.id)).toEqual(['ok-a', 'ok-b'])
  expect(result.current.taskSearchFailures).toEqual(['gitlab · down'])
  expect(result.current.taskSearchLoading).toBe(true)
  // Every request ran once; the hung host took the workers only after other hosts ran out of work.
  expect(Object.fromEntries(runs)).toEqual({
    'runtime:hung': 4,
    'runtime:ok': 2,
    'runtime:down': 1
  })
})
