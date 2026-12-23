import { describe, expect, it } from 'vitest'
import {
  matchesGuestReboundWorktreeChord,
  matchesGuestWindowMoveShortcut
} from './browser-guest-tab-shortcut'

describe('matchesGuestReboundWorktreeChord', () => {
  it('leaves a rebound chord that types a character with the page', () => {
    const macOptionJ = { key: '∆', code: 'KeyJ', alt: true }
    expect(
      matchesGuestReboundWorktreeChord(macOptionJ, 'darwin', {
        'worktree.navigateDown': ['Alt+J']
      })
    ).toBe(false)
    const altGrQ = { key: '@', code: 'KeyQ', alt: true, control: true }
    expect(
      matchesGuestReboundWorktreeChord(altGrQ, 'win32', {
        'worktree.navigateDown': ['Ctrl+Alt+Q']
      })
    ).toBe(false)
  })

  it('leaves a rebound chord pressed during IME composition with the page', () => {
    const input = { key: 'K', code: 'KeyK', meta: true, shift: true, isComposing: true }
    const keybindings = { 'worktree.navigateUp': ['Mod+Shift+K'] }
    expect(matchesGuestReboundWorktreeChord(input, 'darwin', keybindings)).toBe(false)
    expect(
      matchesGuestReboundWorktreeChord({ ...input, isComposing: false }, 'darwin', keybindings)
    ).toBe(true)
  })
})

describe('matchesGuestWindowMoveShortcut', () => {
  it('stays unbound by default and matches user-bound workspace and move-back chords', () => {
    const moveWorkspaceInput = { key: 'U', code: 'KeyU', meta: true, shift: true }
    const moveBackInput = { key: 'L', code: 'KeyL', meta: true, shift: true }
    expect(matchesGuestWindowMoveShortcut(moveWorkspaceInput, 'darwin', undefined)).toBe(false)
    expect(matchesGuestWindowMoveShortcut(moveBackInput, 'darwin', {})).toBe(false)

    const keybindings = {
      'window.moveWorkspaceToNewWindow': ['Mod+Shift+U'],
      'window.moveBackToMainWindow': ['Mod+Shift+L']
    }
    expect(matchesGuestWindowMoveShortcut(moveWorkspaceInput, 'darwin', keybindings)).toBe(true)
    expect(matchesGuestWindowMoveShortcut(moveBackInput, 'darwin', keybindings)).toBe(true)
    expect(
      matchesGuestWindowMoveShortcut(
        { key: 'U', code: 'KeyU', control: true, shift: true },
        'linux',
        keybindings
      )
    ).toBe(true)
  })

  it('leaves IME composition, Option+char, and AltGr text-producing chords with the page', () => {
    const composing = { key: 'U', code: 'KeyU', meta: true, shift: true, isComposing: true }
    expect(
      matchesGuestWindowMoveShortcut(composing, 'darwin', {
        'window.moveWorkspaceToNewWindow': ['Mod+Shift+U']
      })
    ).toBe(false)

    const macOptionJ = { key: '∆', code: 'KeyJ', alt: true }
    expect(
      matchesGuestWindowMoveShortcut(macOptionJ, 'darwin', {
        'window.moveWorkspaceToNewWindow': ['Alt+J']
      })
    ).toBe(false)

    const altGrQ = { key: '@', code: 'KeyQ', alt: true, control: true }
    expect(
      matchesGuestWindowMoveShortcut(altGrQ, 'win32', {
        'window.moveBackToMainWindow': ['Ctrl+Alt+Q']
      })
    ).toBe(false)
  })
})
