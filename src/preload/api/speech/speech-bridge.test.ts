import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import {
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST
} from '#shared/backend/backend-service-constants'
import type * as DesktopCoreOwnerSwitch from '#shared/backend/desktop-core-owner-switch'

vi.mock('#shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopCoreOwnerSwitch>()),
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true,
  BACKEND_DOCUMENT_IPC_ARGUMENT: process.argv[0]
}))

it('finishes with the last sound even when stop races the initial document connection', async () => {
  const { port1, port2 } = new MessageChannel()
  const ipc = Object.assign(new EventEmitter(), {
    async invoke(channel: string, token: string) {
      if (channel !== BACKEND_PORT_REQUEST) {
        throw new Error('Recording left the document port')
      }
      ipc.emit(BACKEND_PORT_DELIVERY, { ports: [port1] }, { token, incarnation: 'core' })
    }
  })
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  const audio: number[] = []
  const ended = Promise.withResolvers<void>()
  port2.onmessage = async ({ data, ports }) => {
    if (!data.method) {
      return
    }
    const reply = (result: unknown): void =>
      port2.postMessage({ id: data.id, ok: true, result, _meta: { runtimeId: 'core' } })
    if (data.params.channel === 'speech:startDictation' && ports.length === 1) {
      const [input] = ports
      input.onmessage = (event) => {
        if (event.data.type === 'end') {
          input.close()
          ended.resolve()
        } else {
          audio.push(...event.data.samples)
        }
      }
      reply({ directAudio: true })
    } else if (data.params.channel === 'speech:stopDictation') {
      await ended.promise
      reply(audio)
    } else {
      reply(null)
    }
  }
  try {
    const { speechApi } = await import('./speech-bridge')
    await speechApi.startDictation('whisper-tiny', undefined, 'desktop')
    const feed = speechApi.feedAudio(new Float32Array([0.25, -0.5]), 16000)
    const stop = speechApi.stopDictation()
    await expect(Promise.all([feed, stop])).resolves.toEqual([false, [0.25, -0.5]])
  } finally {
    port1.close()
    port2.close()
    vi.doUnmock('electron')
  }
})
