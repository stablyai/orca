import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import {
  BACKEND_CONNECTION_CHANGED,
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST
} from '#shared/backend/backend-service-constants'
import type * as DesktopCoreOwnerSwitch from '#shared/backend/desktop-core-owner-switch'

vi.mock('#shared/backend/desktop-core-owner-switch', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopCoreOwnerSwitch>()),
  ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true,
  BACKEND_DOCUMENT_IPC_ARGUMENT: process.argv[0]
}))

it.each([false, true])(
  'stop drains the exact remaining audio across a port handoff (GPU replay: %s)',
  async (replay) => {
    vi.resetModules()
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
      if (replay && data.params.channel === 'speech:startDictation') {
        ports[0].close()
        reply({ directAudio: true, generation: 'gpu', stallSeconds: 30 })
      } else if (ports.length === 1) {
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
        if (replay) {
          port2.postMessage({
            t: 'push',
            c: 'speech:replay',
            p: [{ sessionId: 'desktop' }, { generation: 'gpu', samples: 1 }]
          })
        }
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
      await expect(Promise.all([feed, stop])).resolves.toEqual([
        false,
        replay ? [-0.5] : [0.25, -0.5]
      ])
    } finally {
      port1.close()
      port2.close()
      vi.doUnmock('electron')
    }
  }
)

it('backend disconnect settles retired stop without waiting and isolates replacement recording', async () => {
  vi.resetModules()
  let portRequests = 0
  const heldDeliveries: (() => void)[] = []
  const portsToClose: MessagePort[] = []
  const replacementAudio: number[] = []
  const replacementEnded = Promise.withResolvers<void>()
  const ipc = Object.assign(new EventEmitter(), {
    async invoke(channel: string, token: string) {
      if (channel !== BACKEND_PORT_REQUEST) {
        throw new Error('Recording left the document port')
      }
      portRequests += 1
      const { port1, port2 } = new MessageChannel()
      portsToClose.push(port1, port2)
      const incarnation = `core-${portRequests}`
      port2.onmessage = async ({ data, ports }) => {
        if (!data.method) {
          return
        }
        const reply = (result: unknown): void =>
          port2.postMessage({ id: data.id, ok: true, result, _meta: { runtimeId: incarnation } })
        if (data.params.channel === 'speech:startDictation' && ports.length === 1) {
          const [input] = ports
          input.onmessage = (event) => {
            if (incarnation === 'core-2') {
              if (event.data.type === 'end') {
                input.close()
                replacementEnded.resolve()
              } else {
                replacementAudio.push(...event.data.samples)
              }
            }
          }
          reply({ directAudio: true })
        } else if (data.params.channel === 'speech:stopDictation') {
          await replacementEnded.promise
          reply(replacementAudio)
        } else {
          reply(null)
        }
      }
      const deliver = () =>
        ipc.emit(BACKEND_PORT_DELIVERY, { ports: [port1] }, { token, incarnation })
      if (portRequests === 1) {
        deliver()
      } else {
        heldDeliveries.push(deliver)
      }
    }
  })
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  try {
    const { speechApi } = await import('./speech-bridge')
    const events: string[] = []
    let retryStart: Promise<void> | undefined
    speechApi.onError((data) => {
      events.push(`error:${data.sessionId}`)
      // Synchronously start a replacement on the same session id while backend is still down.
      retryStart = speechApi.startDictation('whisper-tiny', undefined, 'same')
    })
    speechApi.onStopped((data) => events.push(`stopped:${data.sessionId}`))

    await speechApi.startDictation('whisper-tiny', undefined, 'same')
    ipc.emit(BACKEND_CONNECTION_CHANGED, {}, { connected: false, unavailable: false })
    // Retired stop must resolve immediately without opening another port request; only retryStart requested core-2.
    await expect(speechApi.stopDictation('other-retired')).resolves.toBeUndefined()
    expect(events).toEqual(['error:same'])
    expect(portRequests).toBe(2)

    // Old port frames after disconnect cannot reach the replacement once core-2 arrives.
    portsToClose[1].postMessage({ t: 'push', c: 'speech:stopped', p: [{ sessionId: 'same' }] })
    heldDeliveries.shift()?.()
    await retryStart
    await speechApi.feedAudio(new Float32Array([0.5]), 16000, 'same')
    await expect(speechApi.stopDictation('same')).resolves.toEqual([0.5])
  } finally {
    portsToClose.forEach((p) => p.close())
    vi.doUnmock('electron')
  }
})
