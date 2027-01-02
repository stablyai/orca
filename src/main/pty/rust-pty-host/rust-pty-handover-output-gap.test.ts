import { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { ManagedShellLifecycle } from '../../managed-shell-lifecycle'
import { RustPtyHostClient } from './rust-pty-host-client'

function frame(kind: number, payload: Buffer) {
  const header = Buffer.alloc(5)
  header.writeUInt32BE(payload.length)
  header[4] = kind
  return Buffer.concat([header, payload])
}

describe('Rust handover output gaps', () => {
  it.each([
    ['resumeStream', false, false, false],
    ['resumeStream', true, false, false],
    ['abortHandover', true, false, false],
    ['resumeStream', true, true, false],
    ['abortHandover', true, true, false],
    ['resumeStream', true, false, true],
    ['abortHandover', true, true, true]
  ] as const)(
    'fences %s replay in one read (gap=%s late=%s carry=%s)',
    async (operation, gap, late, carry) => {
      const lifecycle = new ManagedShellLifecycle('gap-fixture')
      lifecycle.accept('\x1b]777;orca-shell-lifecycle;gap-')
      const visible = gap ? 'VISIBLE_AFTER_OVERFLOW' : 'VISIBLE_AFTER_SPLIT'
      const data = Buffer.from(
        gap
          ? `777;orca-shell-lifecycle;gap-fixture;2;prompt\x07${visible}`
          : `fixture;1;prompt\x07${visible}`
      )
      const payload = Buffer.alloc(8 + data.length)
      payload.writeUInt32BE(1)
      payload.writeInt32BE(123, 4)
      data.copy(payload, 8)
      let replyAndData: Buffer | undefined
      let requestId = 0
      const socket = new Socket()
      socket._read = () => {}
      socket._write = (command, _encoding, callback) => {
        const { id } = JSON.parse(command.subarray(5).toString())
        requestId = id
        const packet = Buffer.concat([
          frame(
            0x81,
            Buffer.from(
              JSON.stringify({
                id,
                ok: true,
                payload: { resumed: true, droppedBytesByPty: { '1': gap ? 4_194_304 : 0 } }
              })
            )
          ),
          frame(0x82, payload)
        ])
        if (late) {
          replyAndData = packet
        } else {
          socket.push(packet)
        }
        callback()
      }
      const client = new RustPtyHostClient(
        {
          kind: 'detached',
          socket,
          endpoint: { socketPath: '', tokenPath: '', pidPath: '' }
        },
        () => {}
      )
      const handle = client.adoptPty({
        ptyId: 1,
        pid: 123,
        cols: 80,
        rows: 24,
        shellPath: '/bin/bash',
        ...(carry && operation === 'resumeStream' ? { initialUtf8Carry: Buffer.from([0xe2]) } : {})
      })
      if (carry && operation === 'abortHandover') {
        handle.handleData(123, Buffer.from([0xe2]))
      }
      let output = ''
      handle.onData((data) => {
        output += lifecycle.accept(data)
      })
      try {
        if (late) {
          vi.useFakeTimers()
        }
        const request = client[operation](50, (ptyId) => {
          if (ptyId === 1) {
            lifecycle.invalidateOutputGap()
          }
        })
        if (late) {
          const rejected = expect(request).rejects.toThrow('timed out')
          await vi.advanceTimersByTimeAsync(51)
          await rejected
          const latePacket = replyAndData!
          const next = client.resumeStream(50)
          socket.emit('data', latePacket)
          socket.emit(
            'data',
            frame(
              0x81,
              Buffer.from(JSON.stringify({ id: requestId, ok: true, payload: { resumed: true } }))
            )
          )
          await next
        } else {
          await request
        }
        expect(output).toBe(visible)
        if (gap) {
          expect(await lifecycle.observe('no-children')).toMatchObject({
            phase: 'unknown',
            reason: 'output-gap'
          })
        }
      } finally {
        try {
          await client.shutdown({ skipRpc: true })
        } finally {
          vi.useRealTimers()
        }
      }
    }
  )
})
