import { describe, expect, it, vi } from 'vitest'
import {
  BinaryChannelOpcode,
  decodeBinaryChannelFrame,
  encodeBinaryChannelFrame,
  MAX_OPEN_BINARY_CHANNELS
} from '../../../../shared/remote-runtime/protocol/runtime-binary-channel'
import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { RuntimeBinaryChannels, type OpenedBinaryChannel } from './runtime-binary-channels'
import { RuntimeBinaryMessageRouter } from './runtime-binary-message-router'

const input = (streamId: number, text: string): Uint8Array =>
  encodeTerminalStreamFrame({
    opcode: TerminalStreamOpcode.Input,
    streamId,
    seq: 1,
    payload: new TextEncoder().encode(text)
  })

const data = (channel: number, payload: Uint8Array): Uint8Array =>
  encodeBinaryChannelFrame({ opcode: BinaryChannelOpcode.Data, channel, payload })

function host(releaseConnection?: (connectionId: string) => void) {
  const router = new RuntimeBinaryMessageRouter()
  const released: string[] = []
  const channels = new RuntimeBinaryChannels((connectionId) => {
    released.push(connectionId)
    router.deleteConnection(connectionId)
    releaseConnection?.(connectionId)
  })
  const receive = (bytes: Uint8Array): void => {
    if (!channels.route('socket', bytes, (id, payload) => router.dispatch(id, payload))) {
      router.dispatch('socket', bytes)
    }
  }
  const open = (channel: number, send: OpenedBinaryChannel['sendBinary'] = () => true) => {
    const opened = channels.open('socket', channel, send, [])
    if ('error' in opened) {
      throw new Error(opened.error)
    }
    return opened
  }
  return { router, channels, released, receive, open }
}

describe('runtime binary channels', () => {
  it('drops late and malformed channel frames even after its last channel closed', () => {
    const { router, receive, open } = host()
    const raw: number[] = []
    router.registerRawMessage('socket', (bytes) => raw.push(bytes.length))
    open(1).release()
    receive(data(1, new Uint8Array(3)))
    const malformed = [
      Uint8Array.of(0x6d, 2, 1, 0, 1, 0, 0, 0),
      Uint8Array.of(0x6d, 1, 3, 0, 1, 0, 0, 0),
      Uint8Array.of(0x6d, 1, 1, 0, 0, 0, 0, 0),
      Uint8Array.of(0x6d, 1, 1, 7, 1, 0, 0, 0),
      Uint8Array.of(0x6d, 1, 1)
    ]
    for (const frame of malformed) {
      receive(frame)
    }
    expect(raw).toEqual([])
    // Frames that aren't channel frames still reach the socket's own handler.
    receive(Uint8Array.of(1, 2))
    expect(raw).toEqual([2])
  })

  it('caps open channels, frees a slot on release, and lets calls join an open channel', () => {
    const { channels, open } = host()
    const first = open(1)
    const call = open(1)
    expect(call.connectionId).toBe(first.connectionId)
    // A joined request ending leaves the channel to the stream that opened it.
    call.release()
    expect(first.signal.aborted).toBe(false)
    for (let channel = 2; channel <= MAX_OPEN_BINARY_CHANNELS; channel += 1) {
      open(channel)
    }
    expect(channels.open('socket', MAX_OPEN_BINARY_CHANNELS + 1, () => true, [])).toEqual({
      error: 'Too many binary channels are open on this connection.'
    })
    first.release()
    expect(first.signal.aborted).toBe(true)
    expect('error' in channels.open('socket', MAX_OPEN_BINARY_CHANNELS + 1, () => true, [])).toBe(
      false
    )
  })

  it('releases every channel on socket close even when one cleanup throws', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { channels, released, open } = host((connectionId) => {
      if (connectionId.endsWith('#1')) {
        throw new Error('cleanup failed')
      }
    })
    const a = open(1)
    const b = open(2)
    channels.closeSocket('socket')
    expect(released).toEqual([a.connectionId, b.connectionId])
    expect(b.signal.aborted).toBe(true)
    errors.mockRestore()
  })

  it('encodes only valid channel numbers and decodes only well-formed frames', () => {
    const frame = data(0xffffffff, Uint8Array.of(1, 2, 3))
    expect(decodeBinaryChannelFrame(frame)).toEqual({
      opcode: BinaryChannelOpcode.Data,
      channel: 0xffffffff,
      payload: Uint8Array.of(1, 2, 3)
    })
    expect(() => data(0, new Uint8Array())).toThrow(RangeError)
    expect(decodeBinaryChannelFrame(input(1, 'x'))).toBeNull()
    expect(decodeBinaryChannelFrame(frame.subarray(0, 7))).toBeNull()
  })
})
