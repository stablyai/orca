// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { matchFindNavigationShortcut } from './find-navigation-shortcut'
import { useFindNavigationKeys } from './use-find-navigation-keys'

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

describe('useFindNavigationKeys', () => {
  const globalOwners: ((event: KeyboardEvent) => void)[] = []
  afterEach(() => {
    cleanup()
    for (const owner of globalOwners.splice(0)) {
      removeAppKeyListener('keydown', owner)
    }
    document.body.replaceChildren()
  })

  const setup = (enabled: boolean, moved = true) => {
    const root = document.createElement('div')
    const inside = document.createElement('span')
    const outside = document.createElement('span')
    root.append(inside)
    document.body.append(root, outside)
    const rootRef = { current: root }
    const moveToMatch = vi.fn(() => moved)
    const globalOwner = vi.fn()
    addAppKeyListener('keydown', globalOwner)
    globalOwners.push(globalOwner)
    renderHook(() => useFindNavigationKeys(rootRef, enabled, moveToMatch))
    const press = (target: Element, init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      return event
    }
    return { inside, outside, moveToMatch, globalOwner, press }
  }

  it('claims Mod+G and Mod+Shift+G inside the surface and blocks earlier-registered global owners', () => {
    const { inside, moveToMatch, globalOwner, press } = setup(true)
    const mod = getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
    const next = press(inside, { key: 'g', code: 'KeyG', ...mod })
    expect(next.defaultPrevented).toBe(true)
    expect(moveToMatch).toHaveBeenLastCalledWith(1)
    press(inside, { key: 'G', code: 'KeyG', shiftKey: true, ...mod })
    expect(moveToMatch).toHaveBeenLastCalledWith(-1)
    expect(globalOwner).not.toHaveBeenCalled()
  })

  it('leaves other keys and events outside the surface to global owners', () => {
    const { inside, outside, moveToMatch, globalOwner, press } = setup(true)
    const mod = getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
    press(inside, { key: 'G', code: 'KeyG', shiftKey: true, altKey: true, ...mod })
    press(outside, { key: 'G', code: 'KeyG', shiftKey: true, ...mod })
    expect(moveToMatch).not.toHaveBeenCalled()
    expect(globalOwner).toHaveBeenCalledTimes(2)
  })

  it('leaves the chord to global owners while the find bar is closed', () => {
    const { inside, moveToMatch, globalOwner, press } = setup(false)
    const mod = getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
    press(inside, { key: 'g', code: 'KeyG', ...mod })
    expect(moveToMatch).not.toHaveBeenCalled()
    expect(globalOwner).toHaveBeenCalledOnce()
  })

  it('leaves the chord to global owners when the live query has nothing to step to', () => {
    // Why: the surface stays enabled while its debounced count can lag the live query; only a real move claims the chord.
    const { inside, moveToMatch, globalOwner, press } = setup(true, false)
    const mod = getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
    const event = press(inside, { key: 'G', code: 'KeyG', shiftKey: true, ...mod })
    expect(moveToMatch).toHaveBeenCalledWith(-1)
    expect(event.defaultPrevented).toBe(false)
    expect(globalOwner).toHaveBeenCalledOnce()
  })
})
