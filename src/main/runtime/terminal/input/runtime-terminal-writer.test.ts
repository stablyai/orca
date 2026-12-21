import { describe, expect, it, vi } from 'vitest'
import { TERMINAL_INPUT_CHUNK_MAX_BYTES } from '../../../../shared/terminal/input/terminal-input'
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

  it('stamps claimFocus on the first dispatch only and consumes it', async () => {
    const writes: { data: string; claimFocus?: boolean }[] = []
    const writer = new RuntimeTerminalWriter((_ptyId, data, _inputKind, claimFocus) => {
      writes.push({ data, claimFocus })
      return true
    })
    const options = { inputKind: 'driving' as const, claimFocus: true }
    await writer.writeChunks('pty-1', 'a'.repeat(TERMINAL_INPUT_CHUNK_MAX_BYTES + 1), options)
    expect(writes.length).toBeGreaterThan(1)
    expect(writes[0]?.claimFocus).toBe(true)
    expect(writes.slice(1).every((entry) => entry.claimFocus === undefined)).toBe(true)
    expect(options.claimFocus).toBeUndefined()
  })

  it('stamps claimFocus on a payload-only dispatch', async () => {
    const writes: { data: string; claimFocus?: boolean }[] = []
    const writer = new RuntimeTerminalWriter((_ptyId, data, _inputKind, claimFocus) => {
      writes.push({ data, claimFocus })
      return true
    })
    await writer.writeAction('pty-1', {}, 'payload', { inputKind: 'driving', claimFocus: true })
    expect(writes).toEqual([{ data: 'payload', claimFocus: true }])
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
