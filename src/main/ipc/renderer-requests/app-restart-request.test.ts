import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null }
}))

const { registerAppWindow, resetAppWindowRegistryForTests } =
  await import('../../window/app-window-registry')
const { isOrcaAppWindowRenderer, routeAppRestartRequest } = await import('./app-restart-request')

function fakeWindow(id: number, type: ReturnType<WebContents['getType']> = 'window') {
  let destroyed = false
  const send = vi.fn()
  const contents = {
    id,
    send,
    isDestroyed: () => destroyed,
    getType: () => type,
    getURL: () => 'file:///orca/index.html',
    once: vi.fn()
  }
  const win = {
    webContents: contents,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn()
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub BrowserWindow with only the members read by app-window-registry.
    win: win as unknown as BrowserWindow,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub WebContents with only the members read by trust checks.
    contents: contents as unknown as WebContents,
    send,
    destroy: () => {
      destroyed = true
    }
  }
}

let main = fakeWindow(1)
let space = fakeWindow(2)
let popout = fakeWindow(3)
let workspace = fakeWindow(4)
const guest = fakeWindow(5, 'webview')

beforeEach(() => {
  resetAppWindowRegistryForTests()
  main = fakeWindow(1)
  space = fakeWindow(2)
  popout = fakeWindow(3)
  workspace = fakeWindow(4)
  registerAppWindow(main.win, { kind: 'main', restore: 'none' })
  registerAppWindow(space.win, { kind: 'space', restore: 'own' })
  registerAppWindow(popout.win, { kind: 'dashboard', restore: 'own' })
  registerAppWindow(workspace.win, { kind: 'workspace', restore: 'window-list', windowKey: 'w-1' })
})

afterEach(() => {
  resetAppWindowRegistryForTests()
})

it('accepts only Orca app windows, never guest content', () => {
  expect(isOrcaAppWindowRenderer(main.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(space.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(popout.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(workspace.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(guest.contents)).toBe(false)
  expect(() => routeAppRestartRequest(guest.contents)).toThrow('Unauthorized app restart request')
})

it('hands a companion or secondary window restart to the main window, which owns the close guards', () => {
  expect(routeAppRestartRequest(space.contents)).toBe('handed-to-main-window')
  expect(routeAppRestartRequest(popout.contents)).toBe('handed-to-main-window')
  expect(routeAppRestartRequest(workspace.contents)).toBe('handed-to-main-window')
  expect(main.send).toHaveBeenCalledTimes(3)
  expect(main.send).toHaveBeenCalledWith('app:restartRequested')

  expect(routeAppRestartRequest(main.contents)).toBe('restart')
  expect(main.send).toHaveBeenCalledTimes(3)
})

it('restarts directly when no main window is left to veto the quit', () => {
  main.destroy()

  expect(routeAppRestartRequest(space.contents)).toBe('restart')
  expect(routeAppRestartRequest(workspace.contents)).toBe('restart')
  expect(main.send).not.toHaveBeenCalled()
})
