import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST
} from '#shared/backend/backend-service-constants'
import { isDocumentInvokeChannel } from '#shared/backend/backend-document-ipc'
import type * as DesktopCoreOwnerSwitch from '#shared/backend/desktop-core-owner-switch'
import { adaptRendererPort } from '../../backend/acquire-backend-port'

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
  const core = new BackendPortRpc(adaptRendererPort(port2), 'core', async (_, request) => {
    if (
      !request ||
      typeof request !== 'object' ||
      !('channel' in request) ||
      !isDocumentInvokeChannel(request.channel) ||
      !('args' in request) ||
      !Array.isArray(request.args)
    ) {
      throw new Error('Not a document call')
    }
    if (request.channel === 'speech:stopDictation') {
      return audio.slice()
    }
    const [bytes] = request.args
    if (request.channel === 'speech:feedAudio' && bytes instanceof Uint8Array) {
      audio.push(...new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4))
    }
    return false
  })
  try {
    const { speechApi } = await import('./speech-bridge')
    const feed = speechApi.feedAudio(new Float32Array([0.25, -0.5]), 16000)
    const stop = speechApi.stopDictation()
    await expect(Promise.all([feed, stop])).resolves.toEqual([false, [0.25, -0.5]])
  } finally {
    port1.close()
    core.close()
    vi.doUnmock('electron')
  }
})
