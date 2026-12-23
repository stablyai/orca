// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  FIND_BAR_OPEN_ATTRIBUTE,
  handleOpenFindBarKeyDown,
  hasOpenFindBar,
  matchFindNavigationShortcut
} from './find-navigation-shortcut'

const key = (overrides: Partial<KeyboardEvent>) => ({
  key: 'g',
  code: 'KeyG',
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides
})

describe('matchFindNavigationShortcut', () => {
  it('maps Cmd+G and Cmd+Shift+G on macOS', () => {
    expect(matchFindNavigationShortcut(key({ metaKey: true }), 'darwin')).toBe(1)
    expect(
      matchFindNavigationShortcut(key({ key: 'G', metaKey: true, shiftKey: true }), 'darwin')
    ).toBe(-1)
  })

  it('maps Ctrl+G and Ctrl+Shift+G elsewhere', () => {
    expect(matchFindNavigationShortcut(key({ ctrlKey: true }), 'linux')).toBe(1)
    expect(
      matchFindNavigationShortcut(key({ key: 'G', ctrlKey: true, shiftKey: true }), 'win32')
    ).toBe(-1)
  })

  it('ignores the wrong modifier, Alt, and other keys', () => {
    expect(matchFindNavigationShortcut(key({ ctrlKey: true }), 'darwin')).toBeNull()
    expect(matchFindNavigationShortcut(key({ metaKey: true }), 'linux')).toBeNull()
    expect(matchFindNavigationShortcut(key({ metaKey: true, altKey: true }), 'darwin')).toBeNull()
    expect(
      matchFindNavigationShortcut(key({ key: 'f', code: 'KeyF', metaKey: true }), 'darwin')
    ).toBeNull()
    expect(matchFindNavigationShortcut(key({}), 'darwin')).toBeNull()
  })
})

describe('hasOpenFindBar', () => {
  it('reports whether a find bar is mounted', () => {
    const container = document.createElement('div')
    expect(hasOpenFindBar(container)).toBe(false)
    const bar = document.createElement('div')
    bar.setAttribute(FIND_BAR_OPEN_ATTRIBUTE, '')
    container.append(bar)
    expect(hasOpenFindBar(container)).toBe(true)
  })
})

describe('handleOpenFindBarKeyDown', () => {
  const run = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { cancelable: true, ...init })
    const close = vi.fn()
    const moveToMatch = vi.fn()
    const handled = handleOpenFindBarKeyDown(event, 'darwin', { close, moveToMatch })
    return { event, handled, close, moveToMatch }
  }

  it('steps through matches with Cmd+G and Cmd+Shift+G and claims the chord', () => {
    const next = run({ key: 'g', code: 'KeyG', metaKey: true })
    expect(next.handled).toBe(true)
    expect(next.event.defaultPrevented).toBe(true)
    expect(next.moveToMatch).toHaveBeenCalledWith(1)
    const previous = run({ key: 'G', code: 'KeyG', metaKey: true, shiftKey: true })
    expect(previous.moveToMatch).toHaveBeenCalledWith(-1)
    expect(previous.close).not.toHaveBeenCalled()
  })

  it('closes on Escape and leaves other keys alone', () => {
    const escape = run({ key: 'Escape', code: 'Escape' })
    expect(escape.handled).toBe(true)
    expect(escape.close).toHaveBeenCalledOnce()
    const other = run({ key: 'g', code: 'KeyG' })
    expect(other.handled).toBe(false)
    expect(other.event.defaultPrevented).toBe(false)
    expect(other.moveToMatch).not.toHaveBeenCalled()
  })
})
