import { describe, expect, it } from 'vitest'
import {
  buildShortcutLocalSearchMatcher,
  normalizeShortcutLocalSearchQuery,
  type ShortcutRowModel
} from './ShortcutFilterRail'

const row: ShortcutRowModel = {
  item: {
    id: 'editor.find',
    title: 'İnceleme notu ekle',
    group: 'Editor',
    scope: 'editor',
    searchKeywords: [],
    defaultBindings: { darwin: [], linux: [], win32: [] }
  },
  groupTitle: 'Editor',
  effective: [],
  modified: false,
  clearOnly: false,
  warnings: []
}

describe('ShortcutFilterRail search helpers', () => {
  it('matches lowercase queries against shortcut labels beginning with capital İ', () => {
    const query = normalizeShortcutLocalSearchQuery('inceleme notu ekle')

    expect(query).toBe('inceleme notu ekle')
    expect(buildShortcutLocalSearchMatcher([row], query ?? '', 'linux')(row)).toBe(true)
  })
})
