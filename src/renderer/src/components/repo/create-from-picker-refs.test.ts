// @vitest-environment happy-dom
// A stopped distro's refusal keeps the picker's last-known refs; only Retry reads as a user act (E9).
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const stopped = new Error(
  "WSL distro 'Ubuntu' is not running. Retry, or open a terminal in it, to start it."
)
let running = true
const getDefault = vi.fn(
  async (_host: string, _repo: string, _options: { wakeWslDistro?: boolean }) =>
    running
      ? { defaultBaseRef: 'origin/main', remoteCount: 1 }
      : { defaultBaseRef: null, remoteCount: 0, refusedWslDistro: 'Ubuntu' }
)
const search = vi.fn(
  async (
    _host: string,
    _repo: string,
    _query: string,
    _limit: number,
    _options: { wakeWslDistro?: boolean }
  ) => {
    if (!running) {
      throw stopped
    }
    return ['origin/main', 'wt1']
  }
)
vi.mock('@/runtime/source-control/references/runtime-repo-client', () => ({
  getRuntimeRepoBaseRefDefault: (...args: Parameters<typeof getDefault>) => getDefault(...args),
  searchRuntimeRepoBaseRefs: (...args: Parameters<typeof search>) => search(...args)
}))

import { useCreateFromPickerRefs } from './create-from-picker-refs'

const pickerArgs = { repoHostId: 'local' as const, repoId: 'repo-a', open: true, query: '' }

it('keeps the last-known refs while the distro is stopped and wakes it only on Retry', async () => {
  const first = renderHook(() => useCreateFromPickerRefs(pickerArgs))
  await waitFor(() => expect(first.result.current.searchResults).toEqual(['origin/main', 'wt1']))
  first.unmount()

  running = false
  const reopened = renderHook(() => useCreateFromPickerRefs(pickerArgs))
  await waitFor(() => expect(reopened.result.current.refusedWslDistro).not.toBeNull())
  await waitFor(() => expect(reopened.result.current.isSearching).toBe(false))
  expect(reopened.result.current.refusedWslDistro).toEqual({ distro: 'Ubuntu', state: 'stopped' })
  expect(reopened.result.current.defaultBaseRef).toBe('origin/main')
  expect(reopened.result.current.searchResults).toEqual(['origin/main', 'wt1'])
  expect(getDefault.mock.calls.every(([, , options]) => !options.wakeWslDistro)).toBe(true)

  running = true
  act(() => reopened.result.current.retryStartingWslDistro())
  await waitFor(() => expect(reopened.result.current.refusedWslDistro).toBeNull())
  expect(getDefault.mock.calls.at(-1)?.[2]).toEqual({ wakeWslDistro: true })
  await waitFor(() => expect(search.mock.calls.at(-1)?.[4]).toEqual({ wakeWslDistro: true }))
})

it('drops the wake of a Retry whose search the picker closed before it ran', async () => {
  running = false
  const picker = renderHook((props: typeof pickerArgs) => useCreateFromPickerRefs(props), {
    initialProps: { ...pickerArgs, repoId: 'repo-b' }
  })
  await waitFor(() => expect(picker.result.current.refusedWslDistro).not.toBeNull())
  await waitFor(() => expect(picker.result.current.isSearching).toBe(false))

  act(() => picker.result.current.retryStartingWslDistro())
  picker.rerender({ ...pickerArgs, repoId: 'repo-b', open: false })
  search.mockClear()
  picker.rerender({ ...pickerArgs, repoId: 'repo-b', open: true })

  await waitFor(() => expect(search).toHaveBeenCalled())
  expect(search.mock.calls.every(([, , , , options]) => !options.wakeWslDistro)).toBe(true)
})

it('sends no wake on a search typed after a Retry that already ran', async () => {
  running = false
  const picker = renderHook((props: typeof pickerArgs) => useCreateFromPickerRefs(props), {
    initialProps: { ...pickerArgs, repoId: 'repo-c' }
  })
  await waitFor(() => expect(picker.result.current.refusedWslDistro).not.toBeNull())
  await waitFor(() => expect(picker.result.current.isSearching).toBe(false))

  running = true
  act(() => picker.result.current.retryStartingWslDistro())
  await waitFor(() => expect(search.mock.calls.at(-1)?.[4]).toEqual({ wakeWslDistro: true }))
  search.mockClear()
  picker.rerender({ ...pickerArgs, repoId: 'repo-c', query: 'wt' })

  await waitFor(() => expect(search).toHaveBeenCalled())
  expect(
    search.mock.calls.every(([, , query, , options]) => query === 'wt' && !options.wakeWslDistro)
  ).toBe(true)
})
