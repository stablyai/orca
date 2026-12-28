// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useEmulatorScreenKeyboard } from './use-emulator-screen-keyboard'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

describe('typing into the emulator pane', () => {
  beforeEach(() => {
    callRuntimeRpc.mockResolvedValue({ physicalKeys: false })
    vi.stubGlobal('api', undefined)
    Reflect.set(window, 'api', { app: { onKeyboardLayoutChanged: () => () => {} } })
  })

  it('names the device the pane shows, not whichever is active for the workspace', async () => {
    const { result } = renderHook(() =>
      useEmulatorScreenKeyboard({
        cancelKeyboardFrames: () => {},
        canInteract: true,
        captureRef: { current: null },
        deviceId: 'device-a',
        scrcpyKeyboard: null,
        sendKeyboardFrames: () => true,
        worktreeId: 'workspace'
      })
    )
    act(() => result.current.enableKeyboardCapture())

    const paste = {
      clipboardData: { getData: () => 'secret' },
      preventDefault: () => {},
      stopPropagation: () => {}
    }
    await act(async () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlePaste reads only these members.
      result.current.handlePaste(paste as never)
    })

    const typed = callRuntimeRpc.mock.calls.find(([, method]) => method === 'emulator.type')
    expect(typed?.[2]).toMatchObject({ text: 'secret', device: 'device-a' })
  })
})
