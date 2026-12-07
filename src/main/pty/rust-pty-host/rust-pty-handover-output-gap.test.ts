import { Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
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
    ['resumeStream', false],
    ['resumeStream', true],
    ['abortHandover', true]
  ] as const)('fences %s replay in the same socket read (gap=%s)', async (operation, gap) => {
    const lifecycle = new ManagedShellLifecycle('gap-fixture')
    lifecycle.accept('\x1b]777;orca-shell-lifecycle;gap-')
    const visible = gap ? 'VISIBLE_AFTER_OVERFLOW' : 'VISIBLE_AFTER_SPLIT'
    const data = Buffer.from(gap ? visible : `fixture;1;prompt\x07${visible}`)
    const payload = Buffer.alloc(8 + data.length)
    payload.writeUInt32BE(1)
    payload.writeInt32BE(123, 4)
    data.copy(payload, 8)
    const socket = new Socket()
    socket._read = () => {}
    socket._write = (command, _encoding, callback) => {
      const { id } = JSON.parse(command.subarray(5).toString())
      socket.push(
        Buffer.concat([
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
      )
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
      shellPath: '/bin/bash'
    })
    let output = ''
    handle.onData((data) => {
      output += lifecycle.accept(data)
    })
    try {
      await client[operation](5_000, (ptyId) => {
        if (ptyId === 1) {
          lifecycle.invalidateOutputGap()
        }
      })
      expect(output).toBe(visible)
      if (gap) {
        expect(await lifecycle.observe('no-children')).toMatchObject({
          phase: 'unknown',
          reason: 'output-gap'
        })
      }
    } finally {
      await client.shutdown({ skipRpc: true })
    }
  })
})
