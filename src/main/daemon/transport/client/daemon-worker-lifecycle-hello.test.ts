import { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { sendDaemonHello } from './daemon-client-hello-handshake'

it.each([undefined, false, 'true', 1, true])(
  'only accepts literal owner capability true from hello: %s',
  async (proof) => {
    const socket = new Socket()
    const write = vi.spyOn(socket, 'write').mockImplementation(() => {
      queueMicrotask(() =>
        socket.emit(
          'data',
          Buffer.from(
            `${JSON.stringify({
              type: 'hello',
              ok: true,
              daemonIdentity: {
                pid: 1,
                startedAtMs: 1,
                launchNonce: 'fixture',
                workerLifecycle: true,
                workerLifecycleNodePty: proof
              }
            })}\n`
          )
        )
      )
      return true
    })
    try {
      const result = await sendDaemonHello({
        socket,
        token: 'fixture',
        role: 'control',
        timeoutMs: 1000,
        protocolVersion: 0,
        clientId: 'fixture'
      })
      expect(result.identity?.workerLifecycle).toBe(true)
      expect(result.identity?.workerLifecycleNodePty).toBe(proof === true ? true : undefined)
    } finally {
      write.mockRestore()
      socket.destroy()
    }
  }
)
