// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'
import { snapshotOf } from './status-bar-orca-memory-fake-api'
import { LEASE_ACK_TIMEOUT_MS } from './resource-view-lease-acquisition'

type LeaseReply = { resolve: (accepted: boolean) => void; reject: (error: Error) => void }

/** Each open lease call waits for the test to answer it; closes answer at once. */
function install() {
  const opens: LeaseReply[] = []
  const setResourceViewActive = vi.fn((active: boolean, _sequence: number) =>
    active
      ? new Promise<boolean>((resolve, reject) => {
          opens.push({ resolve, reject })
        })
      : Promise.resolve(false)
  )
  const getSnapshot = vi.fn(() => Promise.resolve(snapshotOf(1, 1_000)))
  vi.stubGlobal('api', { memory: { getSnapshot, setResourceViewActive } })
  return { opens, setResourceViewActive, getSnapshot }
}

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useResourceMemorySnapshot lease confirmation', () => {
  it('a delayed acknowledgement: no sample, not even from the timer, until main confirms', async () => {
    const api = install()
    renderHook(() => useResourceMemorySnapshot(true))
    await advance(4_000)
    expect(api.getSnapshot).not.toHaveBeenCalled()
    await act(async () => api.opens[0].resolve(true))
    expect(api.getSnapshot).toHaveBeenCalledTimes(1)
    expect(api.getSnapshot).toHaveBeenCalledWith({ resourceManagerView: true })
    await advance(2_000)
    expect(api.getSnapshot).toHaveBeenCalledTimes(2)
  })

  it('a rejected acknowledgement retries twice, then stays unowned and samples nothing', async () => {
    const api = install()
    renderHook(() => useResourceMemorySnapshot(true))
    for (let attempt = 0; attempt < 3; attempt++) {
      await advance()
      await act(async () => api.opens[attempt].resolve(false))
      await advance(4_000)
    }
    await advance(60_000)
    expect(api.opens).toHaveLength(3)
    expect(api.getSnapshot).not.toHaveBeenCalled()
  })

  it('a failed or lost acknowledgement times out and retries with a newer sequence', async () => {
    const api = install()
    renderHook(() => useResourceMemorySnapshot(true))
    await advance()
    api.opens[0].reject(new Error('ipc failed'))
    await advance(1_000)
    expect(api.opens).toHaveLength(2)
    // The second reply never comes back.
    await advance(LEASE_ACK_TIMEOUT_MS + 4_000)
    expect(api.opens).toHaveLength(3)
    const sequences = api.setResourceViewActive.mock.calls.map(([, sequence]) => sequence)
    expect(new Set(sequences).size).toBe(3)
    // A late yes to a given-up attempt confirms nothing.
    await act(async () => api.opens[1].resolve(true))
    expect(api.getSnapshot).not.toHaveBeenCalled()
    await act(async () => api.opens[2].resolve(true))
    expect(api.getSnapshot).toHaveBeenCalledTimes(1)
  })

  it('a reply for an earlier opening never confirms a reopened view', async () => {
    const api = install()
    const hook = renderHook(({ active }) => useResourceMemorySnapshot(active), {
      initialProps: { active: true }
    })
    hook.rerender({ active: false })
    hook.rerender({ active: true })
    await act(async () => api.opens[0].resolve(true))
    await advance(2_000)
    expect(api.getSnapshot).not.toHaveBeenCalled()
    await act(async () => api.opens[1].resolve(true))
    expect(api.getSnapshot).toHaveBeenCalledTimes(1)
  })

  it('a manual refresh before confirmation samples nothing', async () => {
    const api = install()
    const hook = renderHook(() => useResourceMemorySnapshot(true))
    await act(async () => hook.result.current())
    expect(api.getSnapshot).not.toHaveBeenCalled()
  })

  it('holds the lease exactly while the view is active, with an increasing sequence', () => {
    const api = install()
    const hook = renderHook(({ active }) => useResourceMemorySnapshot(active), {
      initialProps: { active: false }
    })
    expect(api.setResourceViewActive).not.toHaveBeenCalled()
    hook.rerender({ active: true })
    hook.rerender({ active: false })
    hook.rerender({ active: true })
    hook.unmount()
    const leaseCalls = api.setResourceViewActive.mock.calls
    expect(leaseCalls.map(([active]) => active)).toEqual([true, false, true, false])
    const sequences = leaseCalls.map(([, sequence]) => sequence)
    expect([...sequences].sort((a, b) => a - b)).toEqual(sequences)
    expect(new Set(sequences).size).toBe(sequences.length)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['missing', undefined],
    ['not callable', 'setResourceViewActive'],
    [
      'throwing',
      () => {
        throw new Error('bridge broke')
      }
    ]
  ])(
    'a %s bridge method is unconfirmed: no throw, no sample, bounded retries',
    async (_kind, method) => {
      const getSnapshot = vi.fn(() => Promise.resolve(snapshotOf(1, 1_000)))
      vi.stubGlobal('api', { memory: { getSnapshot, setResourceViewActive: method } })
      const hook = renderHook(() => useResourceMemorySnapshot(true))
      await advance(60_000)
      await act(async () => hook.result.current())
      expect(getSnapshot).not.toHaveBeenCalled()
      expect(() => hook.unmount()).not.toThrow()
      expect(vi.getTimerCount()).toBe(0)
    }
  )
})
