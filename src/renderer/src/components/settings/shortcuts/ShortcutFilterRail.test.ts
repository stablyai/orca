import { describe, expect, it } from 'vitest'
import {
  buildShortcutLocalSearchMatcher,
  normalizeShortcutLocalSearchQuery,
  type ShortcutRowModel
} from './ShortcutFilterRail'

function makeRow(
  overrides: Partial<ShortcutRowModel> & {
    item: ShortcutRowModel['item']
    groupTitle: string
  }
): ShortcutRowModel {
  return {
    effective: [],
    modified: false,
    clearOnly: false,
    warnings: [],
    ...overrides
  }
}

const toggleSidebarRow = makeRow({
  groupTitle: 'Navigation',
  effective: ['Mod+B'],
  item: {
    id: 'view.toggleSidebar',
    title: 'Toggle Sidebar',
    description: 'Show or hide the sidebar',
    scope: 'window',
    category: 'Navigation',
    defaultBinding: 'Mod+B',
    searchKeywords: ['panel', 'left']
  } as ShortcutRowModel['item']
})

const splitPaneRightRow = makeRow({
  groupTitle: 'Workspace',
  effective: ['Ctrl+Alt+C'],
  item: {
    id: 'pane.splitRight',
    title: 'Split Pane Right',
    description: 'Split active pane to the right',
    scope: 'window',
    category: 'Workspace',
    defaultBinding: 'Ctrl+Alt+C',
    searchKeywords: ['horizontal', 'divide']
  } as ShortcutRowModel['item']
})

const openCommandPaletteRow = makeRow({
  groupTitle: 'General',
  effective: ['Mod+Shift+P'],
  item: {
    id: 'palette.open',
    title: 'Open Command Palette',
    description: 'Open command palette',
    scope: 'window',
    category: 'General',
    defaultBinding: 'Mod+Shift+P',
    searchKeywords: ['commands', 'actions']
  } as ShortcutRowModel['item']
})

const rows = [toggleSidebarRow, splitPaneRightRow, openCommandPaletteRow]

describe('buildShortcutLocalSearchMatcher', () => {
  it('matches cross-field queries spanning group title and command title', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'navigation sidebar', 'linux')
    expect(rows.filter(matches)).toEqual([toggleSidebarRow])
  })

  it('matches reordered words across fields', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'sidebar toggle', 'linux')
    expect(rows.filter(matches)).toEqual([toggleSidebarRow])
  })

  it('matches non-adjacent words across group and title', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'workspace right', 'linux')
    expect(rows.filter(matches)).toEqual([splitPaneRightRow])
  })

  it('handles extra whitespace between search words', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'toggle   sidebar', 'linux')
    expect(rows.filter(matches)).toEqual([toggleSidebarRow])
  })

  it('does not match when any search word is missing', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'navigation nonexistent', 'linux')
    expect(rows.filter(matches)).toEqual([])
  })

  it('matches composed queries against decomposed NFD text', () => {
    const nfdRow = makeRow({
      groupTitle: 'Ge\u0301ne\u0301ral',
      effective: [],
      item: {
        id: 'test.cafe',
        title: 'Cafe\u0301',
        description: '',
        scope: 'window',
        category: 'General',
        defaultBinding: '',
        searchKeywords: []
      } as ShortcutRowModel['item']
    })
    const query = normalizeShortcutLocalSearchQuery('Général Café')!
    const matches = buildShortcutLocalSearchMatcher([nfdRow], query, 'darwin')
    expect(matches(nfdRow)).toBe(true)
  })

  it('keeps whole-chord matching strictly by key identity', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'ctrl+a', 'linux')
    expect(matches(splitPaneRightRow)).toBe(false)
  })

  it('keeps modifier name title priority for command', () => {
    const matches = buildShortcutLocalSearchMatcher(rows, 'command', 'darwin')
    expect(matches(openCommandPaletteRow)).toBe(true)
    expect(matches(toggleSidebarRow)).toBe(false)
  })
})
