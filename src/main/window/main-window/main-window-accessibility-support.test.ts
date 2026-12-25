import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { attachWindowAccessibilitySupport } from './main-window-accessibility-support'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: unknown }) => boolean>()
}))

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isAccessibilitySupportEnabled: vi.fn(() => false) }),
  ipcMain: {
    handle: (channel: string, handler: (event: { sender: unknown }) => boolean) => {
      // Electron throws on a second registration, which would fail a startup retry.
      if (handlers.has(channel)) {
        throw new Error(`Second handler for ${channel}`)
      }
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => handlers.delete(channel)
  }
}))

const CHANGED = ['window:accessibility-support-changed', true]

function attach() {
  const contents = { isDestroyed: () => false, send: vi.fn() }
  const detach = attachWindowAccessibilitySupport(contents)
  const read = () => handlers.get('window:isAccessibilitySupportEnabled')?.({ sender: contents })
  return { send: contents.send, detach, read }
}

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(false)
})

it('delivers a late change even after a second caller reads the new value', () => {
  vi.useFakeTimers()
  const window = attach()
  expect(window.read()).toBe(false)
  app.emit('accessibility-support-changed', {}, false)
  vi.advanceTimersByTime(30_000)
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(true)
  expect(window.read()).toBe(true)
  vi.runAllTimers()
  expect(window.send.mock.calls).toEqual([CHANGED])
  window.detach()
})

it('keeps serving the remaining windows after the first one closes', () => {
  vi.useFakeTimers()
  const main = attach()
  const secondary = attach()
  main.read()
  expect(secondary.read()).toBe(false)
  app.emit('accessibility-support-changed', {}, false)
  main.detach()
  vi.mocked(app.isAccessibilitySupportEnabled).mockReturnValue(true)
  vi.runAllTimers()
  expect(main.send).not.toHaveBeenCalled()
  expect(secondary.send.mock.calls).toEqual([CHANGED])
  expect(secondary.read()).toBe(true)
  secondary.detach()
  expect(handlers.size).toBe(0)
  expect(app.listenerCount('accessibility-support-changed')).toBe(0)
})
