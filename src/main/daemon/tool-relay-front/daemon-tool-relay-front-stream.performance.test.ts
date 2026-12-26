// Guards #51086's per-call daemon work: an app that stopped reading its stream gets a bounded
// backlog of front notices, and a tool call's own daemon connection runs no idle check (which
// reads every terminal session) when it closes.
import '../pty-subprocess/testing/mock-descendant-sweep'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonToolRelayFront } from './daemon-tool-relay-front'
import { answerToolRelayFrontRequest } from './daemon-tool-relay-front-requests'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

/** A connected socket whose far end doesn't read until `peer` resumes, so writes stay queued. */
async function unreadStream(): Promise<Socket & { peer: Promise<Socket> }> {
  let accepted: (peer: Socket) => void = () => {}
  const peer = new Promise<Socket>((resolve) => (accepted = resolve))
  const server: Server = createServer((socket) => {
    socket.pause()
    accepted(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  const socket = connect(port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  cleanups.push(async () => {
    ;(await peer).destroy()
    socket.destroy()
    await new Promise((resolve) => server.close(resolve))
  })
  return Object.assign(socket, { peer })
}

describe.skipIf(process.platform === 'win32')('front notices on a stalled app stream', () => {
  it('stop queueing past the unread bound, however many relay ends follow', async () => {
    const front = new DaemonToolRelayFront('start-1')
    cleanups.push(() => front.dispose())
    const control = await unreadStream()
    const stream = await unreadStream()
    const client = {
      clientId: 'app',
      controlSocket: control,
      streamSocket: stream,
      authenticatedPairEstablished: true
    }
    await answerToolRelayFrontRequest(
      { id: '1', type: 'toolRelayFrontServe' },
      client,
      control,
      front
    )
    // Each relay end is announced on the stream; far more than the socket and the bound can hold.
    const grant = { owner: 'scout', token: 'tok', folders: { bot: '/bots/scout' } }
    for (let relay = 0; relay < 300_000; relay += 1) {
      front.kept.keep(`r-${relay}`, `chat-${relay}`, { grants: [grant] })
      front.forgetKept(`r-${relay}`)
    }
    // At most one notice past the bound (the write that crossed it) is queued.
    expect(stream.writableLength).toBeLessThanOrEqual(1024 * 1024 + 1024)
    // Once the app reads again, the ends held back come as one notice to serve again.
    const reader = await stream.peer
    const changed = new Promise<void>((resolve) => {
      let tail = ''
      reader.on('data', (chunk) => {
        tail = (tail + chunk.toString('utf8')).slice(-4096)
        if (tail.includes('"keptChanged":true')) {
          resolve()
        }
      })
    })
    reader.resume()
    await changed
  })
})
