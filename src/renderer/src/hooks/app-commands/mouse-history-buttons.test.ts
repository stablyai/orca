// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { installMouseHistoryButtons } from './mouse-history-buttons'
import { resolveWindowShortcutAction } from '../../../../shared/keybindings/window-shortcut-policy'

describe('mouse history side buttons and Linux worktree history defaults', () => {
  it('steps history on Orca surfaces, yields to embedded browser viewports, and disarms on drag-out or blur', () => {
    const navigated: ('back' | 'forward')[] = []
    const uninstall = installMouseHistoryButtons(window, (dir) => navigated.push(dir))

    const chrome = document.createElement('div')
    const browserViewport = document.createElement('div')
    browserViewport.setAttribute('data-browser-page-viewport-id', 'page-1')
    const browserInner = document.createElement('img')
    browserViewport.appendChild(browserInner)
    const remoteViewport = document.createElement('div')
    remoteViewport.setAttribute('data-browser-page-mouse-history', '')
    const remoteInner = document.createElement('img')
    remoteViewport.appendChild(remoteInner)
    document.body.append(chrome, browserViewport, remoteViewport)

    try {
      // Back and Forward on Orca chrome fire on release and prevent default browser navigation.
      for (const [button, expected] of [
        [3, 'back'],
        [4, 'forward']
      ] as const) {
        const down = new MouseEvent('mousedown', { button, bubbles: true, cancelable: true })
        const up = new MouseEvent('mouseup', { button, bubbles: true, cancelable: true })
        const aux = new MouseEvent('auxclick', { button, bubbles: true, cancelable: true })
        chrome.dispatchEvent(down)
        chrome.dispatchEvent(up)
        chrome.dispatchEvent(aux)
        expect(down.defaultPrevented).toBe(true)
        expect(up.defaultPrevented).toBe(true)
        expect(aux.defaultPrevented).toBe(true)
        expect(navigated.at(-1)).toBe(expected)
      }
      expect(navigated).toEqual(['back', 'forward'])

      // Press inside a browser viewport yields to the page, even if released over Orca chrome.
      for (const pageTarget of [browserInner, remoteInner]) {
        const pageDown = new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true })
        const chromeUp = new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true })
        pageTarget.dispatchEvent(pageDown)
        chrome.dispatchEvent(chromeUp)
        expect(pageDown.defaultPrevented).toBe(false)
        expect(navigated).toEqual(['back', 'forward'])
      }

      // Blur disarms an in-flight press.
      chrome.dispatchEvent(
        new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true })
      )
      window.dispatchEvent(new Event('blur'))
      chrome.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true })
      )
      expect(navigated).toEqual(['back', 'forward'])

      // Modified side-button clicks do not navigate.
      chrome.dispatchEvent(
        new MouseEvent('mousedown', { button: 3, shiftKey: true, bubbles: true, cancelable: true })
      )
      chrome.dispatchEvent(
        new MouseEvent('mouseup', { button: 3, shiftKey: true, bubbles: true, cancelable: true })
      )
      expect(navigated).toEqual(['back', 'forward'])
    } finally {
      uninstall()
      chrome.remove()
      browserViewport.remove()
      remoteViewport.remove()
    }
  })

  it('resolves GNOME-safe Ctrl+Alt+-/= and legacy Ctrl+Alt+Arrows on Linux without stealing Ctrl+Shift+-', () => {
    const ctrlAltMinus = { type: 'keyDown', key: '-', code: 'Minus', control: true, alt: true }
    const ctrlAltEqual = { type: 'keyDown', key: '=', code: 'Equal', control: true, alt: true }
    const ctrlAltLeft = {
      type: 'keyDown',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      control: true,
      alt: true
    }
    const ctrlAltRight = {
      type: 'keyDown',
      key: 'ArrowRight',
      code: 'ArrowRight',
      control: true,
      alt: true
    }
    const ctrlShiftMinus = {
      type: 'keyDown',
      key: '_',
      code: 'Minus',
      control: true,
      shift: true
    }

    expect(resolveWindowShortcutAction(ctrlAltMinus, 'linux')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'back'
    })
    expect(resolveWindowShortcutAction(ctrlAltEqual, 'linux')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'forward'
    })
    expect(resolveWindowShortcutAction(ctrlAltLeft, 'linux')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'back'
    })
    expect(resolveWindowShortcutAction(ctrlAltRight, 'linux')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'forward'
    })
    expect(resolveWindowShortcutAction(ctrlAltMinus, 'win32')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'back'
    })
    expect(resolveWindowShortcutAction(ctrlAltEqual, 'win32')).toEqual({
      type: 'worktreeHistoryNavigate',
      direction: 'forward'
    })
    // Never steal readline undo (Ctrl+_) on Linux.
    expect(resolveWindowShortcutAction(ctrlShiftMinus, 'linux')).toBeNull()
  })
})
