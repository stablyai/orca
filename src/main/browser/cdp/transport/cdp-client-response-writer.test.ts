import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { CdpClientResponseWriter } from './cdp-client-response-writer'

const servers: WebSocketServer[] = []
const peers: WebSocket[] = []

async function connectedPair(): Promise<{ client: WebSocket; nextFrame: () => Promise<string> }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(server)
  await once(server, 'listening')
  const address = server.address()
  if (typeof address === 'string' || address === null) {
    throw new Error('expected a TCP address')
  }
  const accepted = once(server, 'connection')
  const peer = new WebSocket(`ws://127.0.0.1:${address.port}`)
  peers.push(peer)
  const [client] = await accepted
  const frames: string[] = []
  peer.on('message', (data) => frames.push(data.toString()))
  return {
    client,
    nextFrame: async () => {
      while (frames.length === 0) {
        await once(peer, 'message')
      }
      return frames.shift()!
    }
  }
}

const unserializable = {
  toJSON(): never {
    throw new RangeError('Invalid string length')
  }
}

describe('CdpClientResponseWriter', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    for (const peer of peers.splice(0)) {
      peer.terminate()
    }
    for (const server of servers.splice(0)) {
      server.close()
    }
  })

  it('drops an event whose JSON text cannot be built instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, nextFrame } = await connectedPair()
    const writer = new CdpClientResponseWriter(() => client)

    expect(() =>
      writer.send({ method: 'Network.requestWillBeSent', params: unserializable }, client)
    ).not.toThrow()
    writer.send({ method: 'Page.loadEventFired', params: {} }, client)

    expect(await nextFrame()).toBe(JSON.stringify({ method: 'Page.loadEventFired', params: {} }))
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be serialized'),
      expect.objectContaining({ method: 'Network.requestWillBeSent' })
    )
  })

  it('answers a command whose result cannot be serialized with an error on the same id and session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client, nextFrame } = await connectedPair()
    const writer = new CdpClientResponseWriter(() => client)

    writer.recordRequestSessionId(client, 7, { sessionId: 'session-1' })
    writer.sendResult(7, unserializable, client)

    expect(JSON.parse(await nextFrame())).toEqual({
      id: 7,
      sessionId: 'session-1',
      error: { code: -32000, message: expect.any(String) }
    })
  })
})
