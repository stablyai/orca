import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { app, ipcMain } from 'electron'
import { installMainWindowAccessibilitySupport } from './main-window-accessibility-support'

const { registerGetter } = vi.hoisted(() => ({
  registerGetter: vi.fn<(channel: string, getter: () => boolean) => void>()
}))

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isAccessibilitySupportEnabled: vi.fn(() => false) }),
  ipcMain: { handle: registerGetter, removeHandler: vi.fn() }
}))

function install() {
  const send = vi.fn()
  const { dispose } = installMainWindowAccessibilitySupport({
    mainWindow: { isDestroyed: () => false, webContents: { isDestroyed: () => false, send } }
  })
  const getter = registerGetter.mock.lastCall?.[1]
  if (!getter) {
    throw new Error('Missing accessibility getter')
  }
  return { send, dispose, read: getter }
}

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('delivers a late change even after a second caller reads the new value', () => {
  vi.useFakeTimers()
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(false)
  const window = install()
  expect(window.read()).toBe(false)
  app.emit('accessibility-support-changed', {}, false)
  vi.advanceTimersByTime(30_000)
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(true)
  expect(window.read()).toBe(true)
  vi.runAllTimers()
  expect(window.send.mock.calls).toEqual([['window:accessibility-support-changed', true]])
  window.dispose()
})

it('keeps the replacement subscribed when a failed startup window closes late', () => {
  vi.useFakeTimers()
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(false)
  const previous = install()
  previous.read()
  app.emit('accessibility-support-changed', {}, false)
  const current = install()
  current.read()
  previous.dispose()
  expect(ipcMain.removeHandler).toHaveBeenCalledTimes(1)
  expect(app.listenerCount('accessibility-support-changed')).toBe(1)
  app.emit('accessibility-support-changed', {}, false)
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(true)
  vi.runAllTimers()
  expect(previous.send).not.toHaveBeenCalled()
  expect(current.send.mock.calls).toEqual([['window:accessibility-support-changed', true]])
  current.dispose()
})
