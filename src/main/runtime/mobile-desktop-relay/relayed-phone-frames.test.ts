import { describe, expect, it } from 'vitest'
import {
  encodeTerminalStreamFrame,
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame
} from '#shared/browser/screencast/browser-screencast-protocol'
import {
  RelayedPhoneReplies,
  relayedPhoneCapabilities,
  rewriteRelayedPhoneRequest
} from './relayed-phone-frames'

const DESKTOP_TOKEN = 'a'.repeat(48)
const HOST_TOKEN = 'b'.repeat(48)

describe('rewriteRelayedPhoneRequest', () => {
  it('swaps the desktop token everywhere and strips the envelope routing fields', () => {
    const frame = JSON.stringify({
      id: 'r1',
      deviceToken: DESKTOP_TOKEN,
      executionHost: 'runtime:env-1',
      personAsked: true,
      method: 'terminal.unsubscribe',
      params: {
        subscriptionId: `terminal-1:${DESKTOP_TOKEN}`,
        client: { id: DESKTOP_TOKEN, type: 'mobile' },
        nested: [{ mobileClient: { id: DESKTOP_TOKEN } }]
      }
    })
    const rewritten = rewriteRelayedPhoneRequest(frame, DESKTOP_TOKEN, HOST_TOKEN)
    expect(frame).toContain(DESKTOP_TOKEN)
    expect(rewritten).not.toContain(DESKTOP_TOKEN)
    expect(JSON.parse(rewritten)).toEqual({
      id: 'r1',
      method: 'terminal.unsubscribe',
      params: {
        subscriptionId: `terminal-1:${HOST_TOKEN}`,
        client: { id: HOST_TOKEN, type: 'mobile' },
        nested: [{ mobileClient: { id: HOST_TOKEN } }]
      }
    })
  })
})

it('strips transport.paced-frames.v1 because the passthrough socket does not join parts', () => {
  expect(relayedPhoneCapabilities(['transport.paced-frames.v1'])).not.toContain(
    'transport.paced-frames.v1'
  )
})

describe('RelayedPhoneReplies', () => {
  function replies(firstDesktopId = 100) {
    let next = firstDesktopId
    return new RelayedPhoneReplies(() => next++)
  }
  const subscribed = (id: string, streamId: number) =>
    JSON.stringify({
      id,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId },
      _meta: { runtimeId: 'host' }
    })
  const output = (streamId: number) =>
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      streamId,
      seq: 7,
      payload: new TextEncoder().encode('hi')
    })

  it('renumbers host stream ids in results and terminal frame headers into the desktop space', () => {
    const relay = replies()
    relay.noteForwarded('s1')
    relay.noteForwarded('s2')
    // Independent hosts allocate overlapping ids; the phone must see distinct ones.
    expect(JSON.parse(relay.text(subscribed('s1', 1))!.frame).result.streamId).toBe(100)
    expect(JSON.parse(relay.text(subscribed('s2', 2))!.frame).result.streamId).toBe(101)
    const frame = decodeTerminalStreamFrame(relay.binary(output(2))!)
    expect(frame).toMatchObject({ streamId: 101, seq: 7, opcode: TerminalStreamOpcode.Output })
    expect(new TextDecoder().decode(frame!.payload)).toBe('hi')
  })

  it('drops terminal frames for streams the phone was never told of and passes other binary untouched', () => {
    const relay = replies()
    expect(relay.binary(output(9))).toBeNull()
    const screencast = encodeBrowserScreencastFrame({
      opcode: BrowserScreencastOpcode.Frame,
      seq: 1,
      format: 'jpeg',
      metadata: { deviceWidth: 1 },
      image: new Uint8Array([1, 2, 3])
    })
    expect(relay.binary(screencast)).toBe(screencast)
  })
})
