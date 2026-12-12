// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { useLocalAgentCliUpdateCheck } from './use-local-agent-cli-update-check'

const initial = useAppStore.getState()

describe('useLocalAgentCliUpdateCheck', () => {
  const checkAgentCliUpdates = vi.fn(async () => {})
  const clearAgentCliUpdates = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    checkAgentCliUpdates.mockClear()
    clearAgentCliUpdates.mockClear()
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ checkAgentCliUpdates: true }),
      checkAgentCliUpdates,
      clearAgentCliUpdates
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  it('checks after startup delay, rechecks hourly, and clears timers when disabled', () => {
    renderHook(() => useLocalAgentCliUpdateCheck())

    act(() => {
      vi.advanceTimersByTime(14_999)
    })
    expect(checkAgentCliUpdates).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)
    expect(checkAgentCliUpdates).toHaveBeenLastCalledWith({ kind: 'local' })

    act(() => {
      vi.advanceTimersByTime(60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(2)

    act(() => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ checkAgentCliUpdates: false })
      })
    })
    expect(clearAgentCliUpdates).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(2)
  })

  it('clears the periodic timer on unmount', () => {
    const { unmount } = renderHook(() => useLocalAgentCliUpdateCheck())

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)

    unmount()

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60_000)
    })
    expect(checkAgentCliUpdates).toHaveBeenCalledTimes(1)
  })
})
