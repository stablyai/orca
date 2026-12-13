import { describe, expect, it } from 'vitest'
import {
  matchesGuestReboundWorktreeChord,
  matchesGuestTabShortcut
} from './browser-guest-tab-shortcut'

describe('matchesGuestTabShortcut', () => {
  it('hands a user-bound tab.openGitGraph chord back from a browser guest', () => {
    const input = { key: 'g', code: 'KeyG', meta: true, shift: true }
    expect(matchesGuestTabShortcut(input, 'darwin', {}, false)).toBe(false)
    expect(
      matchesGuestTabShortcut(input, 'darwin', { 'tab.openGitGraph': ['Mod+Shift+G'] }, false)
    ).toBe(true)
  })
})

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
