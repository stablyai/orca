import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const send = vi.fn()
  const mainContents = {
    send,
    copy: vi.fn(),
    selectAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn()
  }
  const focusedContents = {
    copy: vi.fn(),
    selectAll: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn()
  }
  const state: {
    send: typeof send
    mainContents: typeof mainContents
    focusedContents: typeof focusedContents
    focusedWindow: { webContents: typeof mainContents } | null
    activeContents: typeof mainContents | typeof focusedContents
    isPopup: boolean
    sendActionToFirstResponder: ReturnType<typeof vi.fn>
  } = {
    send,
    mainContents,
    focusedContents,
    focusedWindow: { webContents: mainContents },
    activeContents: mainContents,
    isPopup: false,
    sendActionToFirstResponder: vi.fn()
  }
  return state
})

vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => state.focusedWindow
  },
  Menu: {
    sendActionToFirstResponder: state.sendActionToFirstResponder
  },
  webContents: {
    getFocusedWebContents: () => state.activeContents
  }
}))

vi.mock('../browser/guest-lifecycle/popups/presentation/native-browser-popup-windows', () => ({
  isNativeBrowserPopupWindow: () => state.isPopup
}))

const { createAppMenuSelectionItem } = await import('./app-menu-selection-item')

function invokeClick(item: Electron.MenuItemConstructorOptions): void {
  if (typeof item.click !== 'function') {
    throw new Error('expected menu item click handler')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: click handler takes no arguments.
  item.click({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
}

describe('createAppMenuSelectionItem', () => {
  beforeEach(() => {
    state.send.mockReset()
    state.sendActionToFirstResponder.mockReset()
    state.focusedWindow = { webContents: state.mainContents }
    state.activeContents = state.mainContents
    state.isPopup = false
    for (const target of [state.mainContents, state.focusedContents]) {
      target.copy.mockReset()
      target.selectAll.mockReset()
      target.undo.mockReset()
      target.redo.mockReset()
    }
  })

  it('uses platform accelerators and keeps non-macOS undo/redo unregistered', () => {
    expect(
      createAppMenuSelectionItem({ action: 'undo', label: 'Undo', isMac: true, platform: 'darwin' })
    ).toMatchObject({
      accelerator: 'Command+Z'
    })
    expect(
      createAppMenuSelectionItem({ action: 'redo', label: 'Redo', isMac: true, platform: 'darwin' })
    ).toMatchObject({
      accelerator: 'Shift+Command+Z'
    })
    expect(
      createAppMenuSelectionItem({ action: 'undo', label: 'Undo', isMac: false, platform: 'win32' })
    ).toMatchObject({
      accelerator: 'Ctrl+Z',
      registerAccelerator: false
    })
    expect(
      createAppMenuSelectionItem({ action: 'redo', label: 'Redo', isMac: false, platform: 'win32' })
    ).toMatchObject({
      accelerator: 'Ctrl+Y',
      registerAccelerator: false
    })
    expect(
      createAppMenuSelectionItem({ action: 'redo', label: 'Redo', isMac: false, platform: 'linux' })
    ).toMatchObject({
      accelerator: 'Shift+Ctrl+Z',
      registerAccelerator: false
    })
  })

  it('sends renderer edit actions for the main window and calls native targets directly', () => {
    for (const action of ['copy', 'select-all', 'undo', 'redo'] as const) {
      invokeClick(
        createAppMenuSelectionItem({ action, label: action, isMac: false, platform: 'win32' })
      )
    }
    expect(state.send.mock.calls).toEqual([
      ['ui:appMenuSelectionAction', 'copy'],
      ['ui:appMenuSelectionAction', 'select-all'],
      ['ui:appMenuSelectionAction', 'undo'],
      ['ui:appMenuSelectionAction', 'redo']
    ])

    state.activeContents = state.focusedContents
    invokeClick(
      createAppMenuSelectionItem({ action: 'undo', label: 'Undo', isMac: false, platform: 'win32' })
    )
    invokeClick(
      createAppMenuSelectionItem({ action: 'redo', label: 'Redo', isMac: false, platform: 'win32' })
    )
    invokeClick(
      createAppMenuSelectionItem({
        action: 'select-all',
        label: 'Select All',
        isMac: false,
        platform: 'win32'
      })
    )
    invokeClick(
      createAppMenuSelectionItem({ action: 'copy', label: 'Copy', isMac: false, platform: 'win32' })
    )
    expect(state.focusedContents.undo).toHaveBeenCalledOnce()
    expect(state.focusedContents.redo).toHaveBeenCalledOnce()
    expect(state.focusedContents.selectAll).toHaveBeenCalledOnce()
    expect(state.focusedContents.copy).toHaveBeenCalledOnce()
  })

  it('dispatches macOS first-responder selectors when no BrowserWindow is focused', () => {
    state.focusedWindow = null
    for (const action of ['copy', 'select-all', 'undo', 'redo'] as const) {
      invokeClick(
        createAppMenuSelectionItem({ action, label: action, isMac: true, platform: 'darwin' })
      )
    }
    expect(state.sendActionToFirstResponder.mock.calls).toEqual([
      ['copy:'],
      ['selectAll:'],
      ['undo:'],
      ['redo:']
    ])
  })
})
