import { describe, expect, it } from 'vitest'
import { buildPickerListEntries } from './picker-list-entries'

describe('buildPickerListEntries', () => {
  it('omits section headers when fewer than two sections are populated and includes them when two or more are', () => {
    const rows = [
      { id: 'a', label: 'alpha' },
      { id: 'b', label: 'beta' }
    ]

    const loneSection = buildPickerListEntries(rows, [
      { id: 'recent', title: 'Recent', items: [] },
      { id: 'projects', title: 'Projects', items: rows }
    ])
    expect(loneSection.some((entry) => entry.kind === 'header')).toBe(false)
    expect(
      loneSection.filter((entry) => entry.kind === 'row').map((entry) => entry.item.id)
    ).toEqual(['a', 'b'])

    const split = buildPickerListEntries(rows, [
      { id: 'recent', title: 'Recent', items: [rows[0]] },
      { id: 'projects', title: 'Projects', items: [rows[1]] }
    ])
    expect(split.filter((entry) => entry.kind === 'header').map((entry) => entry.title)).toEqual([
      'Recent',
      'Projects'
    ])
    expect(split.filter((entry) => entry.kind === 'row').map((entry) => entry.item.id)).toEqual([
      'a',
      'b'
    ])
  })
})
