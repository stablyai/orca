// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useResourceMemorySnapshot } from './use-resource-memory-snapshot'
import { snapshotOf } from './status-bar-orca-memory-fake-api'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useResourceMemorySnapshot lease', () => {
  it('holds the Resources lease exactly while the view is active', () => {
    const setResourceViewActive = vi.fn(() => Promise.resolve())
    vi.stubGlobal('api', {
      memory: {
        getSnapshot: () => Promise.resolve(snapshotOf(1, 1_000)),
        setResourceViewActive
      }
    })
    const hook = renderHook(({ active }) => useResourceMemorySnapshot(active), {
      initialProps: { active: false }
    })
    expect(setResourceViewActive).not.toHaveBeenCalled()
    hook.rerender({ active: true })
    expect(setResourceViewActive).toHaveBeenLastCalledWith(true)
    hook.rerender({ active: false })
    expect(setResourceViewActive).toHaveBeenLastCalledWith(false)
    hook.rerender({ active: true })
    hook.unmount()
    expect(setResourceViewActive).toHaveBeenLastCalledWith(false)
    expect(setResourceViewActive).toHaveBeenCalledTimes(4)
  })
})
