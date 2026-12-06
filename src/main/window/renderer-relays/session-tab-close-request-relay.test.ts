import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => {
  const holder: { main: EventEmitter | null } = { main: null }
  return holder
})
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  ipc.main = new Emitter()
  return { ipcMain: ipc.main }
})

import { requestSessionTabCloseFromRenderer } from './session-tab-close-request-relay'

function startClose() {
  const sent: { requestId: string }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: (): boolean => false,
    send: (_channel: string, request: { requestId: string }) => sent.push(request)
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay uses only isDestroyed, webContents and the closed event.
  const closed = requestSessionTabCloseFromRenderer(window as never, 'tab-1', 'wt-1')
  const respond = (): void => {
    ipc.main?.emit('ui:sessionTabCloseResponse', { sender: webContents }, sent[0])
  }
  return { closed, webContents, respond }
}

it('keeps a pending close across subframe and blocked loads that leave the document intact', async () => {
  const { closed, webContents, respond } = startClose()
  webContents.emit('did-start-loading')
  webContents.isLoadingMainFrame = () => true
  webContents.emit('did-start-navigation', {}, 'https://example.com', false, true)
  webContents.emit('did-start-loading')
  webContents.isLoadingMainFrame = () => false
  webContents.emit('did-stop-loading')
  respond()
  await expect(closed).resolves.toBeUndefined()
})

it('rejects a pending close when a new main document replaces the renderer', async () => {
  const { closed, webContents } = startClose()
  webContents.emit('did-navigate')
  await expect(closed).rejects.toThrow('renderer_unavailable')
})
