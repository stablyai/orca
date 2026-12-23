import { describe, expect, it } from 'vitest'
import { matchesGuestReboundChord } from './browser-guest-tab-shortcut'

describe('matchesGuestReboundChord', () => {
  it('leaves a rebound chord that types a character with the page', () => {
    const macOptionJ = { key: '∆', code: 'KeyJ', alt: true }
    expect(
      matchesGuestReboundChord(macOptionJ, 'darwin', {
        'worktree.navigateDown': ['Alt+J']
      })
    ).toBe(false)
    const altGrQ = { key: '@', code: 'KeyQ', alt: true, control: true }
    expect(
      matchesGuestReboundChord(altGrQ, 'win32', {
        'worktree.navigateDown': ['Ctrl+Alt+Q']
      })
    ).toBe(false)
  })

  it('leaves a rebound chord pressed during IME composition with the page', () => {
    const input = { key: 'K', code: 'KeyK', meta: true, shift: true, isComposing: true }
    const keybindings = { 'worktree.navigateUp': ['Mod+Shift+K'] }
    expect(matchesGuestReboundChord(input, 'darwin', keybindings)).toBe(false)
    expect(matchesGuestReboundChord({ ...input, isComposing: false }, 'darwin', keybindings)).toBe(
      true
    )
  })
})
