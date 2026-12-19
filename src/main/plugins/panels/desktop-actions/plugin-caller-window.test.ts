import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const state = vi.hoisted(() => {
  const sender = { isDestroyed: () => false }
  const makeWindow = (id: number) => ({
    id,
    once: vi.fn(),
    isDestroyed: () => false,
    webContents: { send: vi.fn(), isDestroyed: () => false }
  })
  let currentWindow: ReturnType<typeof makeWindow> | null = null
  return {
    sender,
    hostWindow: makeWindow(1),
    otherWindow: makeWindow(2),
    get currentWindow() {
      return currentWindow
    },
    set currentWindow(window: ReturnType<typeof makeWindow> | null) {
      currentWindow = window
    },
    fullTrust: false
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  dialog: {},
  shell: {},
  webContents: { fromId: () => state.sender },
  BrowserWindow: { fromWebContents: () => state.currentWindow ?? state.hostWindow }
}))
vi.mock('../../../window/app-window-registry', () => ({
  fullAppWindows: () => [],
  isFullTrustWindowSender: () => state.fullTrust
}))

const { installPluginDesktopFrameServices, pluginCallerWindow } =
  await import('./plugin-frame-desktop-services')

const store = {
  getSettings: () => getDefaultSettings('/home/test'),
  updateSettings: vi.fn()
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the services touch only the window's id, close event, liveness and webContents.
installPluginDesktopFrameServices(state.hostWindow as unknown as Electron.BrowserWindow, store)

describe('pluginCallerWindow', () => {
  beforeEach(() => {
    state.currentWindow = null
    state.fullTrust = false
    state.sender.isDestroyed = () => false
    state.hostWindow.isDestroyed = () => false
    state.otherWindow.isDestroyed = () => false
  })

  it('resolves a registered host window from the calling WebContents', () => {
    expect(pluginCallerWindow(7)).toBe(state.hostWindow)
  })

  it('does not fall back to any window without a caller', () => {
    expect(pluginCallerWindow()).toBeNull()
  })

  it('refuses a caller whose WebContents or window is gone', () => {
    state.sender.isDestroyed = () => true
    expect(pluginCallerWindow(7)).toBeNull()
    state.sender.isDestroyed = () => false
    state.hostWindow.isDestroyed = () => true
    expect(pluginCallerWindow(7)).toBeNull()
  })

  it('accepts a full app window that is not a registered host window', () => {
    state.currentWindow = state.otherWindow
    expect(pluginCallerWindow(8)).toBeNull()
    state.fullTrust = true
    expect(pluginCallerWindow(8)).toBe(state.otherWindow)
  })
})
