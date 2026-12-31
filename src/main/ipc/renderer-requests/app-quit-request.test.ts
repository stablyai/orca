import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {},
  webContents: {}
}))

const { registerAppWindow, resetAppWindowRegistryForTests } =
  await import('../../window/app-window-registry')
const { handleAppQuitRequest } = await import('./app-quit-request')

afterEach(resetAppWindowRegistryForTests)

function quitRequest({
  id = 7,
  type = 'window',
  fromSubframe = false
}: { id?: number; type?: ReturnType<WebContents['getType']>; fromSubframe?: boolean } = {}) {
  const mainFrame = {}
  const sender = {
    id,
    mainFrame,
    isDestroyed: () => false,
    getType: () => type,
    getURL: () => 'file:///orca/index.html'
  }
  return { sender, senderFrame: fromSubframe ? {} : mainFrame }
}

it('quits only for the trusted app window main frame', () => {
  const contents = { id: 7, isDestroyed: () => false, once: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these members
  const window = {
    isDestroyed: () => false,
    once: vi.fn(),
    webContents: contents
  } as unknown as BrowserWindow
  registerAppWindow(window, { kind: 'main', restore: 'own' })
  const quit = vi.fn()

  handleAppQuitRequest(quitRequest({ id: 8 }), quit)
  handleAppQuitRequest(quitRequest({ type: 'webview' }), quit)
  handleAppQuitRequest(quitRequest({ fromSubframe: true }), quit)
  expect(quit).not.toHaveBeenCalled()

  handleAppQuitRequest(quitRequest(), quit)
  expect(quit).toHaveBeenCalledTimes(1)
})
