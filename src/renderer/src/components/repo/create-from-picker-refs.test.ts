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
  async (_host: string, _repo: string, _query: string, _limit: number, _options: unknown) => {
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
  await waitFor(() => expect(reopened.result.current.refusedWslDistro).toBe('Ubuntu'))
  await waitFor(() => expect(reopened.result.current.isSearching).toBe(false))
  expect(reopened.result.current.defaultBaseRef).toBe('origin/main')
  expect(reopened.result.current.searchResults).toEqual(['origin/main', 'wt1'])
  expect(getDefault.mock.calls.every(([, , options]) => !options.wakeWslDistro)).toBe(true)

  running = true
  act(() => reopened.result.current.retryStartingWslDistro())
  await waitFor(() => expect(reopened.result.current.refusedWslDistro).toBeNull())
  expect(getDefault.mock.calls.at(-1)?.[2]).toEqual({ wakeWslDistro: true })
  await waitFor(() => expect(search.mock.calls.at(-1)?.[4]).toEqual({ wakeWslDistro: true }))
})
