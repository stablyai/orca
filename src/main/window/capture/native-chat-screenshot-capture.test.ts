import { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_IMAGE_MAX_SOURCE_BYTES,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR
} from '../../../shared/clipboard/clipboard-image'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn() },
  nativeImage: { createFromPath: vi.fn() },
  systemPreferences: { getMediaAccessStatus: vi.fn() }
}))

import {
  captureNativeChatScreenshot,
  captureNativeChatScreenshotOnce,
  withOrcaWindowsHidden,
  type NativeChatScreenshotCaptureEnvironment
} from './native-chat-screenshot-capture'

function captureEnvironment(overrides: Partial<NativeChatScreenshotCaptureEnvironment> = {}) {
  const events: string[] = []
  const environment: NativeChatScreenshotCaptureEnvironment = {
    platform: 'darwin',
    screenPermission: () => 'granted',
    makeTempDir: async () => {
      events.push('temp')
      return '/tmp/orca-screenshot-test'
    },
    removeTempDir: async () => {
      events.push('cleanup')
    },
    fileSize: async () => 128,
    readPng: async () => new Uint8Array([1, 2, 3]),
    runCapture: async () => {
      events.push('capture')
      return { code: 0, stderr: '' }
    },
    afterWindowsHidden: async () => {
      events.push('settled')
    },
    withHiddenWindows: async <T>(body: () => Promise<T>): Promise<T> => {
      events.push('hide')
      try {
        return await body()
      } finally {
        events.push('restore')
      }
    },
    ...overrides
  }
  return { environment, events }
}

describe('captureNativeChatScreenshot', () => {
  it('returns selected PNG bytes only after hiding Orca, and always cleans up', async () => {
    const { environment, events } = captureEnvironment()
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'captured',
      png: new Uint8Array([1, 2, 3])
    })
    expect(events).toEqual(['temp', 'hide', 'settled', 'capture', 'restore', 'cleanup'])
  })

  it('treats a successful exit without a file as cancellation, with restoration and cleanup', async () => {
    const { environment, events } = captureEnvironment({ fileSize: async () => null })
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'cancelled'
    })
    expect(events).toEqual(['temp', 'hide', 'settled', 'capture', 'restore', 'cleanup'])
  })

  it('lets native capture prompt when preflight is denied, then reports the denied result', async () => {
    const { environment, events } = captureEnvironment({
      screenPermission: () => 'denied',
      fileSize: async () => null
    })
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'permission-denied'
    })
    expect(events).toEqual(['temp', 'hide', 'settled', 'capture', 'restore', 'cleanup'])
  })

  it('recognizes permission revoked by the native prompt, and reports other process failures', async () => {
    let permission = 'granted'
    const revoked = captureEnvironment({
      screenPermission: () => permission,
      runCapture: async () => {
        permission = 'denied'
        return { code: 1, stderr: 'screen capture unavailable' }
      }
    })
    await expect(captureNativeChatScreenshot(revoked.environment)).resolves.toEqual({
      status: 'permission-denied'
    })
    expect(revoked.events.at(-2)).toBe('restore')
    expect(revoked.events.at(-1)).toBe('cleanup')

    const failed = captureEnvironment({
      runCapture: async () => ({ code: 1, stderr: 'capture failed' })
    })
    await expect(captureNativeChatScreenshot(failed.environment)).resolves.toEqual({
      status: 'failed',
      detail: 'capture failed'
    })
    expect(failed.events.at(-2)).toBe('restore')
    expect(failed.events.at(-1)).toBe('cleanup')
  })

  it('rejects oversized files before decoding or returning image bytes', async () => {
    let decoded = false
    const { environment } = captureEnvironment({
      fileSize: async () => CLIPBOARD_IMAGE_MAX_SOURCE_BYTES + 1,
      readPng: async () => {
        decoded = true
        return new Uint8Array([1])
      }
    })
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'failed',
      detail: CLIPBOARD_IMAGE_TOO_LARGE_ERROR
    })
    expect(decoded).toBe(false)
  })

  it('does not return PNG bytes when its temporary copy cannot be removed', async () => {
    const { environment } = captureEnvironment({
      removeTempDir: async () => {
        throw new Error('disk cleanup failed')
      }
    })
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'failed',
      detail: 'Could not remove temporary screenshot files: disk cleanup failed'
    })
  })

  it('does not invoke native macOS capture on other platforms', async () => {
    const { environment, events } = captureEnvironment({ platform: 'win32' })
    await expect(captureNativeChatScreenshot(environment)).resolves.toEqual({
      status: 'unsupported'
    })
    expect(events).toEqual([])
  })
})

describe('captureNativeChatScreenshotOnce', () => {
  it('admits one interactive selection at a time and releases the gate after completion', async () => {
    let finish!: (result: { code: number; stderr: string }) => void
    const { environment } = captureEnvironment({
      runCapture: () =>
        new Promise((resolve) => {
          finish = resolve
        })
    })
    const first = captureNativeChatScreenshotOnce(environment)
    await expect(captureNativeChatScreenshotOnce(environment)).resolves.toEqual({ status: 'busy' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish({ code: 0, stderr: '' })
    await expect(first).resolves.toEqual({
      status: 'captured',
      png: new Uint8Array([1, 2, 3])
    })
    const after = captureEnvironment({ platform: 'linux' })
    await expect(captureNativeChatScreenshotOnce(after.environment)).resolves.toEqual({
      status: 'unsupported'
    })
  })
})

describe('withOrcaWindowsHidden', () => {
  it('restores every window hidden by a failed capture and reactivates only the focused one', async () => {
    const fakeWindow = (visible: boolean, focused = false) => {
      const state = { visible, focused }
      return {
        state,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only these window members.
        window: {
          isDestroyed: () => false,
          isVisible: () => state.visible,
          isFocused: () => state.focused,
          hide: () => {
            state.visible = false
            state.focused = false
          },
          showInactive: () => {
            state.visible = true
          },
          show: () => {
            state.visible = true
            state.focused = true
          }
        } as unknown as BrowserWindow
      }
    }
    const first = fakeWindow(true, true)
    const second = fakeWindow(true)
    const alreadyHidden = fakeWindow(false)
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      first.window,
      second.window,
      alreadyHidden.window
    ])

    await expect(
      withOrcaWindowsHidden(async () => {
        expect([first.state.visible, second.state.visible, alreadyHidden.state.visible]).toEqual([
          false,
          false,
          false
        ])
        throw new Error('capture failed')
      })
    ).rejects.toThrow('capture failed')
    expect([first.state.visible, second.state.visible, alreadyHidden.state.visible]).toEqual([
      true,
      true,
      false
    ])
    expect([first.state.focused, second.state.focused]).toEqual([true, false])
  })
})
