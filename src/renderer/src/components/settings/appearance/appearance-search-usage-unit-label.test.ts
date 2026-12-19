import { describe, expect, it } from 'vitest'
import { getStatusBarEntries } from './appearance-search'

describe('status bar settings search', () => {
  it('finds the Used/Remaining label switch', () => {
    expect(getStatusBarEntries().map((entry) => entry.title)).toContain('Used/Remaining label')
  })
})
