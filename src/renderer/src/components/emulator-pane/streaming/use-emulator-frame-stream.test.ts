// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEmulatorFrameStream } from './use-emulator-frame-stream'

function mount(startFrameStream: () => Promise<{ streamId: string }>) {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      emulator: {
        startFrameStream,
        stopFrameStream: vi.fn(async () => {})
      }
    }
  })
  return renderHook(() => useEmulatorFrameStream('https://device/stream', 'key', true))
}

afterEach(cleanup)

describe('useEmulatorFrameStream', () => {
  it('shows the IPC failure reason without Electron wrapper text', async () => {
    const hook = mount(() =>
      Promise.reject(
        new Error("Error invoking remote method 'emulator:frameStreamStart': Error: device offline")
      )
    )
    await waitFor(() => expect(hook.result.current.error).toBe('device offline'))
  })
})
