// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useEmulatorPaneControls } from './use-emulator-pane-controls'

const callRuntimeRpc = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

describe('useEmulatorPaneControls', () => {
  it('rotates a device that reported landscape to portrait on the first press', async () => {
    const { result } = renderHook(() => useEmulatorPaneControls('wt-1'))
    act(() => result.current.syncVisualOrientation('landscape'))
    expect(result.current.visualOrientation).toBe('landscape')
    await act(() => result.current.sendRotate())
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(expect.anything(), 'emulator.rotate', {
      orientation: 'portrait',
      worktree: 'wt-1'
    })
    expect(result.current.visualOrientation).toBe('portrait')
  })
})

describe('useEmulatorPaneControls with a rotate in flight', () => {
  it('keeps a landscape frame report that lands before the portrait rotate answers', async () => {
    let settleRotate: () => void = () => {}
    callRuntimeRpc.mockImplementationOnce(() => {
      const pending = new Promise<object>((resolve) => (settleRotate = () => resolve({})))
      return pending
    })
    const { result } = renderHook(() => useEmulatorPaneControls('wt-1'))
    act(() => result.current.syncVisualOrientation('landscape'))
    let rotate: Promise<unknown> | undefined
    act(() => {
      rotate = result.current.sendRotate()
    })
    // scrcpy reports the frame shape only when it changes, so this is the last word on landscape.
    act(() => result.current.syncVisualOrientation('landscape'))
    await act(async () => {
      settleRotate()
      await rotate
    })
    expect(result.current.visualOrientation).toBe('landscape')
  })
})
