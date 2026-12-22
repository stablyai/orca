// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useFileExplorerManualRefresh } from './useFileExplorerManualRefresh'

describe('useFileExplorerManualRefresh', () => {
  it('rescans an active search only when the previous walk has settled', () => {
    let walking = true
    const hook = renderHook(() => useFileExplorerManualRefresh(null, () => walking))
    act(() => hook.result.current.handleRefresh())
    expect(hook.result.current.refreshCount).toBe(0)
    walking = false
    act(() => hook.result.current.handleRefresh())
    expect(hook.result.current.refreshCount).toBe(1)
    expect(hook.result.current.isRefreshing).toBe(false)
  })

  it('counts each manual refresh so an open search can walk again', async () => {
    let finish = () => {}
    const refreshTree = () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
    const hook = renderHook(() => useFileExplorerManualRefresh(refreshTree))
    expect(hook.result.current.refreshCount).toBe(0)

    act(() => hook.result.current.handleRefresh())
    expect(hook.result.current.refreshCount).toBe(1)
    // A press during a running refresh is ignored, so it does not start a second walk.
    act(() => hook.result.current.handleRefresh())
    expect(hook.result.current.refreshCount).toBe(1)

    await act(async () => finish())
    act(() => hook.result.current.handleRefresh())
    expect(hook.result.current.refreshCount).toBe(2)
  })
})
