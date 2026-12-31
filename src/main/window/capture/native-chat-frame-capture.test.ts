import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  nativeImage: { createFromBitmap: vi.fn() },
  screen: { getDisplayMatching: vi.fn() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import { registerNativeChatFrameCaptureChannel } from './native-chat-frame-capture'

describe('registerNativeChatFrameCaptureChannel', () => {
  it('answers only the trusted main window renderer', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, rect: unknown) => unknown>()
    registerNativeChatFrameCaptureChannel({
      handle: (channel, listener) => handlers.set(channel, listener)
    })
    const handler = handlers.get('nativeChat:captureFrame')!
    const mainWindowStub = {
      webContents: { id: 1, once: () => {}, isDestroyed: () => false },
      once: () => {},
      isDestroyed: () => false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these window members.
    registerAppWindow(mainWindowStub as unknown as BrowserWindow, { kind: 'main', restore: 'none' })
    const from = (id: number) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only these sender members.
      ({
        sender: { id, isDestroyed: () => false, getType: () => 'window', getURL: () => '' }
      }) as unknown as IpcMainInvokeEvent
    // Another window or a webview can't read the screen through this channel.
    await expect(async () =>
      handler(from(2), { x: 0, y: 0, width: 10, height: 10 })
    ).rejects.toThrow('Unauthorized')
    // The main window gets past the check, on to reading its window (none here).
    await expect(async () =>
      handler(from(1), { x: 0, y: 0, width: 10, height: 10 })
    ).rejects.toThrow('No window to capture')
    resetAppWindowRegistryForTests()
  })
})
