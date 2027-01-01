import { describe, expect, it } from 'vitest'
import {
  customPickerValue,
  filterPullRequestPickerOptions,
  getPullRequestPickerQueryState,
  type PickerOption
} from './PRFilterPickers'

const options: PickerOption[] = [
  { key: 'İstanbul', primary: 'İstanbul' },
  { key: 'Kadıköy', primary: 'Kadıköy' },
  { key: 'Bob’s bug', primary: 'Bob’s bug' }
]

describe('filterPullRequestPickerOptions', () => {
  it('matches labels that differ only in Turkish casing or curly quotes', () => {
    expect(filterPullRequestPickerOptions(options, 'istanbul').map((o) => o.key)).toEqual([
      'İstanbul'
    ])
    expect(filterPullRequestPickerOptions(options, 'kadiköy').map((o) => o.key)).toEqual([
      'Kadıköy'
    ])
    expect(filterPullRequestPickerOptions(options, "bob's bug").map((o) => o.key)).toEqual([
      'Bob’s bug'
    ])
  })

  it('does not offer a custom value when a folded match already exists', () => {
    const query = 'istanbul'
    const state = getPullRequestPickerQueryState(query)
    const filtered = filterPullRequestPickerOptions(options, query)
    expect(customPickerValue(filtered, state, true)).toBeNull()
  })
})
