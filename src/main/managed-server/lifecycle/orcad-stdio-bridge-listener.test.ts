import { connect, type Socket } from 'node:net'
import { once } from 'node:events'
import { Duplex, PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { listenOrcadStdioBridge } from './orcad-stdio-bridge-listener'
import { ORCAD_STDIO_BRIDGE_READY } from './orcad-stdio-bridge-script'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'

// Exceeds the decoder's buffering, so a piped channel stalls on backpressure unless it is unpiped.
const IN_FLIGHT_OUTPUT = Buffer.alloc(256 * 1024, 'x')

// Mirrors ssh2: no auto 'close', and CHANNEL_CLOSE withholds 'close' until the stream emits 'end'.
class Ssh2ShapedChannel extends Duplex {
  readonly stdin = new PassThrough()
  readonly stderr = new PassThrough()

  constructor() {
    super({ emitClose: false })
    this.push(Buffer.from(`${ORCAD_STDIO_BRIDGE_READY}\n`))
  }

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: () => void): void {
    this.push(chunk)
    callback()
  }

  close(): void {
    this.push(IN_FLIGHT_OUTPUT)
    this.push(null)
    this.stderr.push(null)
    if (this.readableEnded) {
      this.emit('close')
    } else {
      this.once('end', () => this.emit('close'))
    }
  }
}

const started: StartedPortForward[] = []

afterEach(async () => {
  await Promise.all(started.splice(0).map((forward) => forward.close()))
})

function echo(socket: Socket, payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let received = ''
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString()
      if (received.includes(payload)) {
        resolve()
      }
    })
    socket.once('error', reject)
    socket.write(payload)
  })
}

it.each([
  { scenario: 'opens after its socket closed', lateOpen: true },
  { scenario: 'is piped when its socket closes', lateOpen: false }
])('releases the slot of a channel that $scenario', async ({ lateOpen }) => {
  const late = Promise.withResolvers<Ssh2ShapedChannel>()
  let calls = 0
  const forward = await listenOrcadStdioBridge(
    {
      id: 'test-forward',
      connectionId: 'test-connection',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: 6800
    },
    async () => {
      calls += 1
      const channel = calls === 1 && lateOpen ? await late.promise : new Ssh2ShapedChannel()
      return { channel, mode: 'raw' }
    },
    1
  )
  started.push(forward)
  const port = forward.entry.localPort

  const first = connect(port, '127.0.0.1')
  await once(first, 'connect')
  await (lateOpen ? vi.waitFor(() => expect(calls).toBe(1)) : echo(first, 'bridged'))
  const second = connect(port, '127.0.0.1')
  await once(second, 'connect')
  if (lateOpen) {
    // The listener's FIN reply means its side of the socket is already destroyed.
    first.end()
    await once(first, 'end')
    late.resolve(new Ssh2ShapedChannel())
  } else {
    first.destroy()
  }

  await vi.waitFor(() => expect(calls).toBe(2))
  await echo(second, 'still-bridged')
  second.destroy()
})
