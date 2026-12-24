import { describe, expect, it, vi } from 'vitest'

const { getFocusedWindow, getFocusedWebContents, sendActionToFirstResponder } = vi.hoisted(() => ({
  getFocusedWindow: vi.fn(),
  getFocusedWebContents: vi.fn(),
  sendActionToFirstResponder: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow },
  Menu: { sendActionToFirstResponder },
  webContents: { getFocusedWebContents }
}))

import { createAppMenuHistoryItem } from './app-menu-history-action'

function click(action: 'undo' | 'redo', isMac: boolean): void {
  const item = createAppMenuHistoryItem({
    action,
    label: action === 'undo' ? 'Undo' : 'Redo',
    isMac
  })
  item.click?.(undefined as never, undefined, undefined as never)
}

describe('Edit menu undo and redo', () => {
  it('asks the focused Orca window to undo instead of the empty DOM undo stack', () => {
    const page = { send: vi.fn(), undo: vi.fn(), redo: vi.fn() }
    getFocusedWindow.mockReturnValue({ webContents: page })
    getFocusedWebContents.mockReturnValue(page)

    click('undo', false)

    expect(page.send).toHaveBeenCalledExactlyOnceWith('ui:appMenuSelectionAction', 'undo')
    expect(page.undo).not.toHaveBeenCalled()
  })

  it('still undoes a focused DevTools page natively', () => {
    const page = { send: vi.fn(), undo: vi.fn(), redo: vi.fn() }
    const devtools = { send: vi.fn(), undo: vi.fn(), redo: vi.fn() }
    getFocusedWindow.mockReturnValue({ webContents: page })
    getFocusedWebContents.mockReturnValue(devtools)

    click('redo', false)

    expect(devtools.redo).toHaveBeenCalledOnce()
    expect(page.send).not.toHaveBeenCalled()
  })

  it('keeps Ctrl+Z and Ctrl+Y off the system accelerator so the page still receives them', () => {
    const undo = createAppMenuHistoryItem({ action: 'undo', label: 'Undo', isMac: false })
    const redo = createAppMenuHistoryItem({ action: 'redo', label: 'Redo', isMac: false })

    expect(undo.role).toBeUndefined()
    expect(undo.accelerator).toBe('CmdOrCtrl+Z')
    expect(undo.registerAccelerator).toBe(false)
    expect(redo.accelerator).toBe('CmdOrCtrl+Y')
    expect(redo.registerAccelerator).toBe(false)
  })

  it('falls back to the macOS first responder when no Orca window is focused', () => {
    getFocusedWindow.mockReturnValue(null)
    sendActionToFirstResponder.mockClear()

    click('undo', true)
    expect(sendActionToFirstResponder).toHaveBeenCalledExactlyOnceWith('undo:')

    sendActionToFirstResponder.mockClear()
    click('undo', false)
    expect(sendActionToFirstResponder).not.toHaveBeenCalled()
  })
})
