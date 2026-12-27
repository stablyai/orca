import { describe, expect, it } from 'vitest'
import {
  BinaryChannelOpcode,
  encodeBinaryChannelFrame
} from '../../../shared/remote-runtime/protocol/runtime-binary-channel'
import type { RelayLink } from './mobile-desktop-relay-link'
import { RelayedBinaryLanes, relayedHostBinary } from './relayed-binary-lanes'
import { RelayedPhoneReplies } from './relayed-phone-frames'

const frame = (channel: number, opcode = BinaryChannelOpcode.Data) =>
  encodeBinaryChannelFrame({ opcode, channel, payload: Uint8Array.of(1) })

function link(connectionId: string, runtime = true, accepts = true) {
  const sent: Uint8Array[] = []
  const replies: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lanes read only these members of a link.
  const relayLink = {
    phone: {
      connectionId,
      reply: (frame: string) => replies.push(frame),
      ...(runtime ? { delegatedScope: 'runtime' } : {})
    },
    channels: new Set<number>(),
    abortController: new AbortController(),
    replies: new RelayedPhoneReplies(() => 99),
    socket: { sendBinary: (bytes: Uint8Array) => accepts && sent.push(bytes) > 0 }
  } as unknown as RelayLink
  return { link: relayLink, sent, replies }
}

const request = (id: string, binaryChannel: unknown = 3) => ({
  id,
  method: 'terminal.multiplex',
  binaryChannel
})

describe('RelayedBinaryLanes', () => {
  it('sends a client channel frame only to the link its own request opened', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const a = link('socket-a')
    const b = link('socket-b')
    expect(lanes.claim(a.link, request('mux'))).toBe(true)

    expect(lanes.route('socket-b', frame(3))).toBe(false)
    expect(lanes.route('socket-a', frame(4))).toBe(false)
    expect(lanes.route('socket-a', frame(3))).toBe(true)
    expect(a.sent).toHaveLength(1)
    expect(b.sent).toHaveLength(0)
  })

  it('refuses a channel another host carries, and a malformed one', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const first = link('socket-a')
    const second = link('socket-a')
    expect(lanes.claim(first.link, request('one'))).toBe(true)
    expect(lanes.claim(second.link, request('two'))).toBe(false)
    expect(JSON.parse(second.replies[0]!)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(lanes.claim(second.link, request('three', 0))).toBe(false)
    expect(second.replies[1]).toContain('invalid_argument')
    expect(second.link.channels.size).toBe(0)
  })

  it('closes a lane when its stream ends, the client closes it, or its link ends', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const a = link('socket-a')
    lanes.claim(a.link, request('mux', 3))
    lanes.claim(a.link, request('echo', 4))
    lanes.claim(a.link, request('other', 5))

    a.link.replies.noteForwarded('mux')
    a.link.replies.text(JSON.stringify({ id: 'mux', ok: true, result: { type: 'done' } }))
    // Each closed lane's late frames are consumed here and never reach the host.
    expect(lanes.route('socket-a', frame(3))).toBe(true)

    expect(lanes.route('socket-a', frame(4, BinaryChannelOpcode.Close))).toBe(true)
    expect(lanes.route('socket-a', frame(4))).toBe(true)

    a.link.abortController.abort()
    expect(lanes.route('socket-a', frame(5))).toBe(true)
    expect(a.link.channels.size).toBe(0)
    // Only the Close went up.
    expect(a.sent).toHaveLength(1)
  })

  it('passes a runtime client only the host channel frames of channels it opened there', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const a = link('socket-a')
    lanes.claim(a.link, request('mux', 3))
    expect(relayedHostBinary(a.link, frame(3))).not.toBeNull()
    expect(relayedHostBinary(a.link, frame(4))).toBeNull()
    expect(relayedHostBinary(a.link, Uint8Array.of(0x6d, 9))).toBeNull()
  })

  it('ends the link when its host socket refuses a frame, rather than dropping input silently', () => {
    const ended: RelayLink[] = []
    const lanes = new RelayedBinaryLanes((ended_, error) => {
      ended.push(ended_)
      expect(error.code).toBe('remote_runtime_unavailable')
    })
    const full = link('socket-a', true, false)
    expect(lanes.claim(full.link, request('mux'))).toBe(true)
    expect(lanes.route('socket-a', frame(3))).toBe(true)
    expect(ended).toEqual([full.link])
  })

  it('releases the lane of a request that never reached the host', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const a = link('socket-a')
    expect(lanes.claim(a.link, request('mux'))).toBe(true)
    lanes.release(a.link, 'mux')
    expect(a.link.channels.size).toBe(0)
    expect(lanes.route('socket-a', frame(3))).toBe(true)
    expect(a.sent).toHaveLength(0)
  })

  it('drops a closed channel’s late frames rather than handing them to this desktop', () => {
    const lanes = new RelayedBinaryLanes(() => {})
    const a = link('socket-a')
    lanes.claim(a.link, request('mux'))
    expect(lanes.route('socket-a', frame(3, BinaryChannelOpcode.Close))).toBe(true)
    // Late: consumed, not routed on to the desktop's own channels.
    expect(lanes.route('socket-a', frame(3))).toBe(true)
    expect(a.sent).toHaveLength(1)
    // A channel this socket never relayed is the desktop's own.
    expect(lanes.route('socket-a', frame(9))).toBe(false)
    lanes.forgetSocket('socket-a')
    expect(lanes.route('socket-a', frame(3))).toBe(false)
  })
})
