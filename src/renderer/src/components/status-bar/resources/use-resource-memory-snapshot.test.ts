// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'
import { snapshotOf } from './status-bar-orca-memory-fake-api'

afterEach(() => {
  vi.unstubAllGlobals()
})

function install() {
  const calls: string[] = []
  let acceptLease: () => void = () => {}
  const setResourceViewActive = vi.fn((active: boolean, sequence: number) => {
    calls.push(`lease ${active} ${sequence}`)
    return active
      ? new Promise<void>((resolve) => {
          acceptLease = resolve
        })
      : Promise.resolve()
  })
  const getSnapshot = vi.fn(() => {
    calls.push('sweep')
    return Promise.resolve(snapshotOf(1, 1_000))
  })
  vi.stubGlobal('api', { memory: { getSnapshot, setResourceViewActive } })
  return { calls, setResourceViewActive, acceptLease: () => acceptLease() }
}

describe('useResourceMemorySnapshot lease', () => {
  it('asks for its first sample only after main accepts the lease', async () => {
    const api = install()
    renderHook(() => useResourceMemorySnapshot(true))
    expect(api.calls).toEqual([expect.stringMatching(/^lease true \d+$/)])
    await act(async () => api.acceptLease())
    expect(api.calls.at(-1)).toBe('sweep')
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
  })
})
