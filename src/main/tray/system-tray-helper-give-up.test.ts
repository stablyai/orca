import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: {
    deferred: (() => void)[]
    helper: { onUnavailable?: (reason: 'fallback' | 'off') => void } | null
  } = { deferred: [], helper: null }
  return state
})
const theme = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    shouldUseDarkColors: false,
    on: (_event: string, listener: () => void) => listeners.add(listener),
    removeListener: (_event: string, listener: () => void) => listeners.delete(listener),
    emit: () => listeners.forEach((listener) => listener()),
    listenerCount: () => listeners.size
  }
})
const image = {
  getScaleFactors: () => [1],
  setTemplateImage: vi.fn(),
  addRepresentation: vi.fn(),
  toDataURL: () => ''
}
vi.mock('electron', () => ({
  Menu: { buildFromTemplate: vi.fn() },
  Tray: vi.fn(),
  nativeTheme: theme
}))
vi.mock('../window/desktop-integration/appkit-scene-mutation', () => ({
  deferAppKitSceneMutation: (fn: () => void) => mocks.deferred.push(fn)
}))
vi.mock('../window/desktop-integration/app-icon', () => ({ createAppIconImage: vi.fn() }))
vi.mock('../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))
vi.mock('../menu/app-menu-quit-item', () => ({ quitAndStopAllSessionsMenuText: () => 'Quit' }))
vi.mock('./tray-attention-icon', () => ({
  composeTrayAttentionIcon: () => image,
  tintTrayTemplateForAttention: () => image
}))
vi.mock('./mac-menu-bar-image', () => ({
  createMacAttentionImage: () => image,
  createMacMenuBarImage: () => image,
  stampMacDevBadge: () => image
}))
vi.mock('./mac-menu-bar-tray', () => ({
  waitForMacMenuBarRetirement: () => Promise.resolve(),
  MacMenuBarTray: class {
    constructor(
      _image: unknown,
      callbacks: { onUnavailable?: (reason: 'fallback' | 'off') => void }
    ) {
      mocks.helper = callbacks
    }
    setImage = vi.fn()
    setTitle = vi.fn()
    setToolTip = vi.fn()
    setMenu = vi.fn()
    isDestroyed = () => false
    destroy = () => Promise.resolve()
  }
}))
vi.mock('./mac-menu-bar-host', () => ({
  awaitMacIconShown: vi.fn(),
  inProcessMenuBarHost: () => 'in-process',
  launchMacMenuBarHost: () => 'helper',
  markMacIconShown: vi.fn(),
  markMacMenuBarHelperUnavailable: vi.fn(),
  reportMenuBarHost: vi.fn()
}))

const platform = process.platform
beforeAll(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
afterAll(() => Object.defineProperty(process, 'platform', { value: platform }))

const runDeferred = (): void => {
  for (const fn of mocks.deferred.splice(0)) {
    fn()
  }
}

it('stops repainting on appearance changes once the helper gives up for the launch', async () => {
  const { createSystemTray, setTrayAttention } = await import('./system-tray')
  const appearance = theme
  createSystemTray({
    appIcon: null,
    isDevInstance: false,
    devInstanceLabel: null,
    onOpen: vi.fn(),
    onOpenSettings: vi.fn(),
    onCheckForUpdates: vi.fn(),
    onQuit: vi.fn(),
    installId: 'install'
  })
  setTrayAttention(true)
  runDeferred()
  appearance.emit()
  expect(mocks.deferred).toHaveLength(1)
  runDeferred()

  mocks.helper?.onUnavailable?.('off')
  runDeferred()
  appearance.emit()
  expect(mocks.deferred).toHaveLength(0)
  expect(appearance.listenerCount()).toBe(0)
})
