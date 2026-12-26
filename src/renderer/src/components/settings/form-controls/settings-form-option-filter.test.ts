import { describe, expect, it } from 'vitest'
import { filterSearchableSelectGroups } from './settings-form-option-filter'

describe('filterSearchableSelectGroups', () => {
  it('matches lowercase queries against options beginning with capital İ', () => {
    const groups = [
      {
        heading: 'Türkçe',
        options: [{ label: 'İleri', keywords: [] }]
      }
    ]

    expect(filterSearchableSelectGroups(groups, 'ileri')).toEqual(groups)
  })
})
