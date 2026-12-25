import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BackendDocumentPeers } from './backend-document-peers'
import { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { BackendTerminalPreview } from './backend-terminal-preview'

it('releases the preview grid before immediate reopen even with a full input budget', async () => {
  const { port1, port2 } = new MessageChannel()
  vi.doMock('electron', () => ({ ipcRenderer: new EventEmitter() }))
  vi.doMock('../../shared/backend/desktop-core-owner-switch', () => ({
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock('../../preload/backend/acquire-backend-port', () => ({
    acquireBackendPort: async () => ({ port: port2, incarnation: 'one' })
  }))
  const { terminalPreviewApi: api } =
    await import('../../preload/api/terminal/terminal-preview-bridge')
  const runtime = new OrcaRuntimeService(null)
  const ptyId = 'folder:f-1@@serve-1'
  let size = { cols: 80, rows: 24 }
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_, cols, rows) => {
      size = { cols, rows }
      return true
    }
  })
  runtime.serializeTerminalBuffer = async () => ({ ...size, data: 'snapshot' })
  const held = Promise.withResolvers<boolean>()
  runtime.writeTerminalPreviewInput = () => held.promise
  const host = createBackendTerminalIpcHost()
  const previews = new BackendTerminalPreview(runtime)
  const peers = new BackendDocumentPeers(
    'one',
    async () => null,
    undefined,
    previews.withPty(host.direct)
  )
  const document = {
    id: crypto.randomUUID(),
    webContentsId: 1,
    windowKey: 'preview',
    role: 'popout',
    trust: 'companion'
  }
  const pending: Promise<boolean>[] = []
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  try {
    expect(
      peers.admit(
        { type: 'client', incarnation: 'one', document },
        {
          postMessage: (message) => port1.postMessage(message),
          onMessage(listener) {
            port1.on('message', listener)
            return () => port1.off('message', listener)
          },
          onClose(listener) {
            port1.on('close', listener)
            return () => port1.off('close', listener)
          },
          close: () => port1.close()
        },
        true
      )
    ).toBe(true)
    const abandoned = 'folder:f-1@@serve-2'
    await Promise.all([api.connect(abandoned), api.unsubscribe(abandoned), api.connect(ptyId)])
    expect(runtime.hasRawTerminalViewSubscriber(abandoned)).toBe(false)
    await api.fit(ptyId, 90, 30)
    expect(runtime.isRemoteDesktopResizeDriven(ptyId)).toBe(true)
    for (let i = 0; i < 32; i++) {
      pending.push(api.input(ptyId, 'a'))
    }
    const close = api.unsubscribe(ptyId)
    const reopen = api.connect(ptyId)
    await close
    expect((await reopen).snapshot?.data).toBe('snapshot')
    expect(runtime.isRemoteDesktopResizeDriven(ptyId)).toBe(false)
    held.resolve(true)
    expect(await Promise.all(pending)).toEqual(Array(32).fill(true))
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(true)
    // Consume the rest of the same second's 512 input credits with no pending replies.
    for (let batch = 0; batch < 15; batch++) {
      await Promise.all(Array.from({ length: 32 }, () => api.input(ptyId, 'a')))
    }
    await expect(api.input(ptyId, 'overflow')).rejects.toThrow('Too many')
    await api.fit(ptyId, 100, 30)
    expect(runtime.isRemoteDesktopResizeDriven(ptyId)).toBe(true)
    await Promise.all([api.unsubscribe(ptyId), api.connect(ptyId)])
    expect(runtime.isRemoteDesktopResizeDriven(ptyId)).toBe(false)
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(true)
    await api.unsubscribe(ptyId)
    await api.connect(abandoned)
    expect(runtime.hasRawTerminalViewSubscriber(ptyId)).toBe(false)
  } finally {
    now.mockRestore()
    held.resolve(true)
    await Promise.allSettled(pending)
    peers.closeAll()
    port2.close()
    previews.dispose()
    host.dispose()
  }
})
