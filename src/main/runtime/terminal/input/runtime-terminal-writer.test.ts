import { describe, expect, it, vi } from 'vitest'
import { RuntimeTerminalWriter } from './runtime-terminal-writer'

describe('RuntimeTerminalWriter cancellation after before-write', () => {
  it('does not dispatch chunks when the signal aborts during before-write', async () => {
    const write = vi.fn(() => true)
    const writer = new RuntimeTerminalWriter(write)
    const controller = new AbortController()
    await expect(
      writer.writeChunks('pty-1', 'hello', {
        inputKind: 'driving',
        signal: controller.signal,
        beforeWrite: async () => {
          controller.abort()
        }
      })
    ).rejects.toThrow('request_aborted')
    expect(write).not.toHaveBeenCalled()
  })

  it('does not dispatch the payload when the signal aborts during before-write', async () => {
    const write = vi.fn(() => true)
    const writer = new RuntimeTerminalWriter(write)
    const controller = new AbortController()
    await expect(
      writer.writeAction('pty-1', {}, 'payload', {
        inputKind: 'driving',
        signal: controller.signal,
        beforeWrite: async () => {
          controller.abort()
        }
      })
    ).rejects.toThrow('request_aborted')
    expect(write).not.toHaveBeenCalled()
  })

  it('dispatches normally when the signal stays live through before-write', async () => {
    const write = vi.fn(() => true)
    const writer = new RuntimeTerminalWriter(write)
    const controller = new AbortController()
    await writer.writeChunks('pty-1', 'hello', {
      inputKind: 'driving',
      signal: controller.signal,
      beforeWrite: async () => {}
    })
    expect(write).toHaveBeenCalled()
  })
})
