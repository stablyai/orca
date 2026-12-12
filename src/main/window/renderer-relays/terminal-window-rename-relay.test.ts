import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => {
  const holder: { main: EventEmitter | null } = { main: null }
  return holder
})
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  ipc.main = new Emitter()
  return { ipcMain: ipc.main }
})

import {
  requestTerminalPaneTitleFromRenderer,
  requestTerminalRenameFromRenderer
} from './terminal-window-rename-relay'

function createWindowHarness() {
  const sent: { channel: string; payload: { requestId: string } & Record<string, unknown> }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: (): boolean => false,
    send: (channel: string, payload: { requestId: string } & Record<string, unknown>) =>
      sent.push({ channel, payload })
  })
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay uses only isDestroyed, webContents and the closed event.
  return { window: window as never, webContents, sent }
}

afterEach(() => {
  vi.useRealTimers()
})

it('waits for the targeted window to acknowledge setPaneTitle and ignores foreign replies', async () => {
  const { window, webContents, sent } = createWindowHarness()
  const pending = requestTerminalPaneTitleFromRenderer(window, 'tab-1', 'leaf-1', 'Build')
  expect(sent).toHaveLength(1)
  expect(sent[0]!.channel).toBe('ui:setPaneTitle')
  const { requestId } = sent[0]!.payload

  ipc.main?.emit(
    'ui:setPaneTitleReply',
    { sender: new EventEmitter() },
    { requestId, applied: true, title: 'Spoofed' }
  )
  ipc.main?.emit(
    'ui:setPaneTitleReply',
    { sender: webContents },
    { requestId, applied: true, title: 'Build' }
  )

  await expect(pending).resolves.toEqual({ applied: true, title: 'Build' })
})

it('rejects a pending window rename with renderer_unavailable when the renderer reloads', async () => {
  const { window, webContents } = createWindowHarness()
  const pending = requestTerminalRenameFromRenderer(window, 'tab-1', 'Server')
  webContents.emit('did-navigate')
  await expect(pending).rejects.toThrow('renderer_unavailable')
})

it('rejects with renderer_unavailable when the renderer never replies before timeout', async () => {
  vi.useFakeTimers()
  const { window } = createWindowHarness()
  const pending = requestTerminalPaneTitleFromRenderer(window, 'tab-1', 'leaf-1', 'Build')
  const rejection = expect(pending).rejects.toThrow('renderer_unavailable')
  await vi.advanceTimersByTimeAsync(10_000)
  await rejection
})
