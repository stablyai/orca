import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import {
  registerUnreadTaskbarBadgeHandler,
  setUnreadTaskbarBadgeCount
} from './taskbar-unread-badge'

vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
  nativeImage: { createFromBitmap: () => ({}) }
}))

function openWindow(id: number) {
  const contents = Object.assign(new EventEmitter(), { id, isDestroyed: () => false })
  const state = { description: '' }
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    setOverlayIcon: (_icon: unknown, description: string) => {
      state.description = description
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture implements the registry and overlay surfaces.
  const browserWindow = window as unknown as BrowserWindow
  registerAppWindow(browserWindow, { kind: id === 1 ? 'main' : 'project', restore: 'none' })
  return { state, browserWindow, contents }
}

it('relocalizes live overlays with unchanged counts without reviving cleared or destroyed overlays', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    await setMainUiLanguage('en')
    registerUnreadTaskbarBadgeHandler(
      () => false,
      () => null
    )
    const main = openWindow(1)
    const project = openWindow(2)
    const cleared = openWindow(3)
    const destroyed = openWindow(4)
    setUnreadTaskbarBadgeCount(main.browserWindow, 2)
    setUnreadTaskbarBadgeCount(project.browserWindow, 1)
    setUnreadTaskbarBadgeCount(cleared.browserWindow, 3)
    setUnreadTaskbarBadgeCount(cleared.browserWindow, 0)
    setUnreadTaskbarBadgeCount(destroyed.browserWindow, 4)
    destroyed.contents.emit('destroyed')
    expect(main.state.description).toBe('2 unread')

    await setMainUiLanguage('es')

    expect(main.state.description).toBe('2 sin leer')
    expect(project.state.description).toBe('1 sin leer')
    expect(cleared.state.description).toBe('')
    expect(destroyed.state.description).toBe('4 unread')
  } finally {
    resetAppWindowRegistryForTests()
    await setMainUiLanguage('en')
    Object.defineProperty(process, 'platform', platform)
  }
})
