import { describe, expect, it } from 'vitest'
import {
  readShortcuts,
  shortcutPath,
  shortcutsKey,
  toggleShortcut,
  type Shortcuts
} from './shortcuts'

describe('explorer shortcuts', () => {
  it('keeps independent memberships across a persisted round trip', () => {
    const item = { path: 'docs/plan.md', directory: false }
    let state: Shortcuts = {
      collapsed: true,
      selected: 'A',
      groups: ['', 'A', 'B'].map((name) => ({ name, items: [] }))
    }
    for (const name of ['', 'A', 'B', 'A']) {
      state = toggleShortcut(state, name, item)
    }
    expect(readShortcuts(JSON.stringify(state), '/work')).toEqual({
      collapsed: true,
      selected: 'A',
      groups: [
        { name: '', items: [item] },
        { name: 'A', items: [] },
        { name: 'B', items: [item] }
      ]
    })
  })
  it('rejects traversal and absolute paths on restore', () => {
    const items = [
      '../secret',
      'a/../../other',
      'a/.. /x',
      'a\\..\\x',
      'D:/other',
      '/etc',
      '//server/root',
      'a:b',
      'a//b',
      'ok',
      'ok'
    ].map((path) => ({ path, directory: true }))
    expect(
      readShortcuts(JSON.stringify({ groups: [{ name: '', items }] }), '/work').groups[0].items
    ).toEqual([{ path: 'ok', directory: true }])
    expect(shortcutPath('C:\\work', 'docs/a.md')).toBe('C:\\work\\docs\\a.md')
  })
  it('isolates accounts, profiles, execution hosts and roots and refuses unknown owners', () => {
    const key = shortcutsKey('p', 'a', 'local', '/work', 'w')
    expect(key).toBeTruthy()
    expect(shortcutsKey('p', 'a', null, '/work', 'w')).toBeNull()
    expect(shortcutsKey('q', 'a', 'local', '/work', 'w')).not.toBe(key)
    expect(shortcutsKey('p', 'b', 'local', '/work', 'w')).not.toBe(key)
    expect(shortcutsKey('p', 'a', 'ssh:h', '/work', 'w')).not.toBe(key)
    expect(shortcutsKey('p', 'a', 'local', '/work2', 'w')).not.toBe(key)
  })
})
