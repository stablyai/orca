import { once } from 'node:events'
import { connect, createServer, type Socket } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { SshConnection } from '../connection/ssh-connection'
import { SshPortForwardManager } from './ssh-port-forward'
import { Ssh2PortForwardProvider } from './ssh2-port-forward-provider'

// Mirrors an ssh2 direct-tcpip channel: half-open, and 'close' only after the readable side ends.
function createRemoteEchoChannel(onRequest: (request: string) => void): Duplex {
  let request = ''
  const channel = new Duplex({
    allowHalfOpen: true,
    emitClose: false,
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      request += chunk.toString()
      callback()
    }
  })
  channel.once('finish', () => {
    onRequest(request)
    setImmediate(() => {
      channel.push('OK\n')
      channel.push(null)
    })
  })
  channel.once('end', () => setImmediate(() => channel.emit('close')))
  return Object.assign(channel, { close: () => {} })
}

// A server reachable only at ::1, which refuses any other direct-tcpip destination, such as "[::1]".
function createIpv6LoopbackSshClient(channel: Duplex): { forwardOut: unknown } {
  return {
    forwardOut: (
      _srcHost: string,
      _srcPort: number,
      dstHost: string,
      _dstPort: number,
      callback: (err: Error | undefined, channel?: Duplex) => void
    ) =>
      dstHost === '::1' ? callback(undefined, channel) : callback(new Error('getaddrinfo failed'))
  }
}

function exchange(port: number): Promise<string> {
  const socket = connect(port, '127.0.0.1')
  return new Promise<string>((resolve, reject) => {
    let received = ''
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString()
    })
    socket.on('error', reject)
    socket.on('close', () => resolve(received))
    socket.end('hello\n')
  }).finally(() => socket.destroy())
}

describe('Ssh2PortForwardProvider', () => {
  it('preserves the remote reply after the local client half-closes its request', async () => {
    let remoteRequest: string | undefined
    const channel = createRemoteEchoChannel((request) => {
      remoteRequest = request
    })
    const client = {
      forwardOut: (
        _srcHost: string,
        _srcPort: number,
        _dstHost: string,
        _dstPort: number,
        callback: (err: Error | undefined, channel: Duplex) => void
      ) => callback(undefined, channel)
    }
    const conn: SshConnection = Object.assign(Object.create(SshConnection.prototype), {
      getClient: () => client
    })

    const forward = await new Ssh2PortForwardProvider().start(conn, {
      id: 'forward-1',
      connectionId: 'conn-1',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: 9000
    })
    const socket = connect(forward.entry.localPort, '127.0.0.1')
    try {
      const response = await new Promise<string>((resolve, reject) => {
        let received = ''
        socket.on('data', (chunk: Buffer) => {
          received += chunk.toString()
        })
        socket.on('error', reject)
        socket.on('close', () => resolve(received))
        socket.end('hello\n')
      })

      expect(remoteRequest).toBe('hello\n')
      expect(response).toBe('OK\n')
    } finally {
      socket.destroy()
      channel.destroy()
      await forward.close()
    }
  })

  it('keeps an established client connected when editing to an occupied local port', async () => {
    const channel = Object.assign(new PassThrough(), { close() {} })
    const client = {
      forwardOut: (
        _srcHost: string,
        _srcPort: number,
        _dstHost: string,
        _dstPort: number,
        callback: (err: Error | undefined, channel: Duplex) => void
      ) => callback(undefined, channel)
    }
    const conn: SshConnection = Object.assign(Object.create(SshConnection.prototype), {
      getClient: () => client,
      isDisposed: () => false
    })
    const manager = new SshPortForwardManager({}, [new Ssh2PortForwardProvider()])
    const occupied = createServer()
    let socket: Socket | undefined
    try {
      occupied.listen(0, '127.0.0.1')
      await once(occupied, 'listening')
      const address = occupied.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected a TCP address for the occupied port')
      }

      const connectionId = 'conn-1'
      const { id, localPort } = await manager.addForward(connectionId, conn, 0, '127.0.0.1', 9000)
      const connected = connect(localPort, '127.0.0.1')
      socket = connected
      const replies: AsyncIterator<Buffer> = connected[Symbol.asyncIterator]()
      const echo = async (message: string): Promise<string> => {
        connected.write(message)
        let received = ''
        while (received.length < message.length) {
          const reply = await replies.next()
          if (reply.done) {
            throw new Error('Forwarded socket closed before the echo arrived')
          }
          received += reply.value.toString()
        }
        return received
      }
      expect(await echo('before')).toBe('before')

      await expect(
        manager.updateForward(id, conn, address.port, '127.0.0.1', 9000)
      ).rejects.toThrow(/EADDRINUSE/)
      expect(manager.listForwards()).toEqual([
        {
          id: 'pf-1',
          connectionId,
          localPort,
          remoteHost: '127.0.0.1',
          remotePort: 9000,
          label: undefined
        }
      ])
      expect(await echo('after')).toBe('after')
    } finally {
      socket?.destroy()
      channel.destroy()
      try {
        await manager.closeAll()
      } finally {
        await new Promise<void>((resolve) => occupied.close(() => resolve()))
      }
    }
  })

  it('reaches a remote IPv6 service whose host was entered as [::1]', async () => {
    const channel = createRemoteEchoChannel(() => {})
    const conn: SshConnection = Object.assign(Object.create(SshConnection.prototype), {
      getClient: () => createIpv6LoopbackSshClient(channel)
    })

    const forward = await new Ssh2PortForwardProvider().start(conn, {
      id: 'forward-ipv6',
      connectionId: 'conn-1',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '[::1]',
      remotePort: 5173
    })
    try {
      expect(await exchange(forward.entry.localPort)).toBe('OK\n')
      expect(forward.entry.remoteHost).toBe('[::1]')
    } finally {
      channel.destroy()
      await forward.close()
    }
  })
})
