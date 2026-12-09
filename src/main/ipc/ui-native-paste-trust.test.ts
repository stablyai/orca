import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { Store } from '../persistence/loading-store/store'

type Sender = {
  id: number
  isDestroyed: () => boolean
  getType: () => 'window'
  getURL: () => string
}
type PasteListener = (event: { sender: Sender }, payload?: { mode?: unknown }) => void

const electron = vi.hoisted(() => ({
  listeners: new Map<string, PasteListener>(),
  windowContents: new Map<Sender, { paste: () => void; pasteAndMatchStyle: () => void }>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn(),
    on: (channel: string, listener: PasteListener) => electron.listeners.set(channel, listener)
  },
  BrowserWindow: {
    fromWebContents: (sender: Sender) => {
      const webContents = electron.windowContents.get(sender)
      return webContents ? { webContents } : null
    }
  },
  webContents: { fromId: () => null }
}))

const { registerUIHandlers, setTrustedUIRendererWebContentsId } = await import('./ui')

function senderWindow(id: number) {
  const sender: Sender = {
    id,
    isDestroyed: () => false,
    getType: () => 'window',
    getURL: () => 'file:///orca/index.html'
  }
  const native = { paste: vi.fn(), pasteAndMatchStyle: vi.fn() }
  electron.windowContents.set(sender, native)
  return { sender, native }
}

it('lets the dashboard pop-out run native paste but not an untrusted window', () => {
  const popout = senderWindow(2)
  const untrusted = senderWindow(3)
  setTrustedUIRendererWebContentsId(1)
  const userData = join(tmpdir(), 'orca-ui-native-paste-trust')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  registerUIHandlers(new Store({ serializedState: '{}' }), {
    isDashboardPopoutRenderer: (sender) => sender === popout.sender
  })
  const performNativePaste = electron.listeners.get('ui:performNativePaste')

  performNativePaste?.({ sender: popout.sender }, { mode: 'paste' })
  performNativePaste?.({ sender: untrusted.sender }, { mode: 'paste' })

  expect(popout.native.paste).toHaveBeenCalledTimes(1)
  expect(untrusted.native.paste).not.toHaveBeenCalled()
})
