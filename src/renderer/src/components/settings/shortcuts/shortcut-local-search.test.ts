import { describe, expect, it } from 'vitest'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import { matchesShortcutLocalSearch, type ShortcutRowModel } from './ShortcutFilterRail'

const forceReload = KEYBINDING_DEFINITIONS.find((item) => item.id === 'app.forceReload')!
const row: ShortcutRowModel = {
  item: forceReload,
  groupTitle: 'Global',
  effective: ['Mod+Shift+R'],
  modified: false,
  clearOnly: false,
  warnings: []
}

describe('matchesShortcutLocalSearch', () => {
  it.each([
    ['shift+command+r', 'darwin', true],
    ['shift', 'darwin', true],
    ['cmd+sh', 'darwin', true],
    ['ctrl+shift+r', 'win32', true],
    ['cmd+r', 'darwin', false],
    ['option', 'darwin', false]
  ] as const)('%s on %s finds Mod+Shift+R: %s', (query, platform, expected) => {
    expect(matchesShortcutLocalSearch(row, query, platform)).toBe(expected)
  })
})
