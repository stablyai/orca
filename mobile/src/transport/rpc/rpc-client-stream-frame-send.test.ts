import { describe, expect, it } from 'vitest'
import { RpcClientStreamRegistry } from './rpc-client-stream-registry'
import type { FrameSend } from './rpc-frame-send'
import type { ConnectionState } from '../connection/connection-state'

// The direct client's stream adapter: only a frame that was sent counts; refused and attempted both replay.
function registry(results: FrameSend[]) {
  let state: ConnectionState = 'disconnected'
  let counter = 0
  const writes: string[] = []
  const streams = new RpcClientStreamRegistry({
    nextId: () => `id-${++counter}`,
    getState: () => state,
    sendFrame: (frame) => {
      writes.push(frame.method)
      return (results.shift() ?? 'sent') === 'sent'
    }
  })
  return {
    streams,
    writes,
    connect: () => {
      state = 'connected'
    }
  }
}

describe('stream adapter over FrameSend', () => {
  for (const failed of ['not-admitted', 'attempted'] as const) {
    it(`T-D35b: a ${failed} replay stays unsent and is sent again on the next authentication`, () => {
      const { streams, writes, connect } = registry([failed])
      streams.subscribe('terminal.subscribe', { terminal: 't' }, () => {})
      connect()
      streams.replayAfterAuthentication()
      expect(writes).toEqual(['terminal.subscribe'])
      streams.replayAfterAuthentication()
      expect(writes).toEqual(['terminal.subscribe', 'terminal.subscribe'])
      // Sent now, so a third authentication does not write it again.
      streams.replayAfterAuthentication()
      expect(writes).toHaveLength(2)
    })

    it(`T-D35b: a held stream resent ${failed} stays unsent for the next replay`, () => {
      const { streams, writes, connect } = registry([failed])
      const held: { resend: (() => void) | null } = { resend: null }
      // Read through a closure: a later reassignment must not narrow the slot for the next call.
      const resendHeld = (): void => held.resend?.()
      streams.subscribe('terminal.subscribe', { terminal: 't' }, () => {}, {
        holdReplay: (send) => {
          held.resend = send
          return true
        }
      })
      connect()
      streams.replayAfterAuthentication()
      expect(writes).toEqual([])
      resendHeld()
      expect(writes).toEqual(['terminal.subscribe'])
      held.resend = null
      streams.replayAfterAuthentication()
      resendHeld()
      expect(writes).toEqual(['terminal.subscribe', 'terminal.subscribe'])
    })
  }
})
