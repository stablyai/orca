import { expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { getLoadedHeadlessEmulator } from '../../../../daemon/emulation/headless-emulator-loader'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { TERMINAL_SUBSCRIBE_METHODS } from './terminal-subscribe-method'

// Give the runtime a fresh loader, separate from the one Vitest preloads for direct PTY tests.
vi.hoisted(() => {
  vi.resetModules()
})

it('seeds only live paired panes when mobile subscriptions share the first emulator import', async () => {
  const runtime = new OrcaRuntimeService()
  const pty = (handle: string) => toRemoteRuntimePtyId(handle, 'paired-host')
  const grid = { cols: 50, rows: 18 }
  let mounted = false
  vi.spyOn(runtime, 'resolveLeafForHandle').mockImplementation((handle) => ({ ptyId: pty(handle) }))
  vi.spyOn(runtime, 'requestRendererTerminalTabMount').mockImplementation((handle) => {
    mounted = handle === 'remount'
    return mounted
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid,
    hasRendererSerializer: (id) => id !== pty('remount') || mounted,
    waitForRendererSerializer: async () => mounted,
    serializeBuffer: async (id) => ({ ...grid, data: `screen ${id}`, seq: 0 })
  })

  const closed = new AbortController()
  vi.doMock('../../../../daemon/emulation/headless-emulator-entry', async (importOriginal) => {
    closed.abort()
    await runtime.onPtyExit(pty('exited'), 0)
    return importOriginal()
  })

  async function subscribe(terminal: string, request = new AbortController()) {
    const events: unknown[] = []
    let screen = ''
    await TERMINAL_SUBSCRIBE_METHODS[0].handler(
      {
        terminal,
        client: { id: 'phone', type: 'mobile' },
        viewport: grid,
        capabilities: { terminalBinaryStream: 1 }
      },
      {
        runtime,
        signal: request.signal,
        sendBinary(bytes) {
          const frame = decodeTerminalStreamFrame(bytes)
          if (frame?.opcode === TerminalStreamOpcode.SnapshotChunk) {
            screen += decodeTerminalStreamText(frame.payload)
          } else if (frame?.opcode === TerminalStreamOpcode.SnapshotEnd) {
            events.push(screen)
            if (terminal !== 'exited') {
              request.abort()
            }
          }
        }
      },
      (event) => events.push(event)
    )
    return events
  }

  try {
    expect(getLoadedHeadlessEmulator).toThrow()
    const [cancelled, exited, ready, remounted] = await Promise.all([
      subscribe('closed', closed),
      subscribe('exited'),
      subscribe('ready'),
      subscribe('remount')
    ])
    expect(cancelled).toEqual([{ type: 'end' }])
    expect(runtime.hasHeadlessTerminalState(pty('closed'))).toBe(false)
    expect(runtime.hasHeadlessTerminalState(pty('exited'))).toBe(false)
    const subscribed = expect.objectContaining({ type: 'subscribed' })
    expect(exited).toEqual([subscribed, expect.any(String), { type: 'end' }])
    for (const [handle, events] of [
      ['ready', ready],
      ['remount', remounted]
    ] as const) {
      const screen = `screen ${pty(handle)}`
      expect(events).toEqual([subscribed, expect.stringContaining(screen), { type: 'end' }])
      expect((await runtime.serializeMainTerminalBuffer(pty(handle)))?.data).toContain(screen)
    }
  } finally {
    vi.doUnmock('../../../../daemon/emulation/headless-emulator-entry')
    await runtime.onPtyExit(pty('ready'), 0)
    await runtime.onPtyExit(pty('remount'), 0)
  }
})
