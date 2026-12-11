import { beforeEach, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'

type OrcaWindows = {
  byId: Map<number, WebContents>
  space: WebContents | null
  popout: WebContents | null
}

const windows = vi.hoisted<OrcaWindows>(() => ({ byId: new Map(), space: null, popout: null }))

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: {},
  webContents: { fromId: (id: number) => windows.byId.get(id) }
}))
vi.mock('../../window/workspace-space-window', () => ({
  isWorkspaceSpaceWindowRenderer: (sender: WebContents) => sender === windows.space
}))
vi.mock('../../window/dashboard-popout-window', () => ({
  isDashboardPopoutRenderer: (sender: WebContents) => sender === windows.popout
}))

const { setTrustedUIRendererWebContentsId } = await import('../ui')
const { isOrcaAppWindowRenderer, routeAppRestartRequest } = await import('./app-restart-request')

function renderer(id: number, type: ReturnType<WebContents['getType']> = 'window') {
  const send = vi.fn()
  const contents: Partial<WebContents> = {
    id,
    send,
    isDestroyed: () => false,
    getType: () => type,
    getURL: () => 'file:///orca/index.html'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members read by the trust checks are stubbed.
  return { contents: contents as WebContents, send }
}

const main = renderer(1)
const space = renderer(2)
const popout = renderer(3)
const guest = renderer(4, 'webview')

beforeEach(() => {
  main.send.mockClear()
  windows.byId = new Map([[1, main.contents]])
  windows.space = space.contents
  windows.popout = popout.contents
  setTrustedUIRendererWebContentsId(1)
})

it('accepts only Orca app windows, never guest content', () => {
  expect(isOrcaAppWindowRenderer(main.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(space.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(popout.contents)).toBe(true)
  expect(isOrcaAppWindowRenderer(guest.contents)).toBe(false)
  expect(() => routeAppRestartRequest(guest.contents)).toThrow('Unauthorized app restart request')
})

it('hands a space or pop-out restart to the main window, which owns the close guards', () => {
  expect(routeAppRestartRequest(space.contents)).toBe('handed-to-main-window')
  expect(routeAppRestartRequest(popout.contents)).toBe('handed-to-main-window')
  expect(main.send).toHaveBeenCalledTimes(2)
  expect(main.send).toHaveBeenCalledWith('app:restartRequested')

  expect(routeAppRestartRequest(main.contents)).toBe('restart')
  expect(main.send).toHaveBeenCalledTimes(2)
})

it('restarts directly when no main window is left to veto the quit', () => {
  windows.byId.clear()

  expect(routeAppRestartRequest(space.contents)).toBe('restart')
  expect(main.send).not.toHaveBeenCalled()
})
