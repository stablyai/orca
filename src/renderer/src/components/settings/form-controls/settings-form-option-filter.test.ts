import { describe, expect, it } from 'vitest'
import { filterSearchableSelectGroups } from './settings-form-option-filter'

describe('filterSearchableSelectGroups', () => {
  it('matches labels, keywords and headings stored decomposed (NFD) from a composed query', () => {
    const decomposed = 'Café'.normalize('NFD')
    const groups = [
      { key: 'label', heading: 'Hosts', options: [{ value: 'label', label: decomposed }] },
      {
        key: 'keyword',
        heading: 'Hosts',
        options: [{ value: 'keyword', label: 'Other', keywords: [decomposed] }]
      },
      { key: 'heading', heading: decomposed, options: [{ value: 'heading', label: 'Other' }] }
    ]
    expect(filterSearchableSelectGroups(groups, 'café'.normalize('NFC')).map((g) => g.key)).toEqual(
      ['label', 'keyword', 'heading']
    )
    expect(filterSearchableSelectGroups(groups, '한글'.normalize('NFC'))).toEqual([])
  })

  it('matches a composed label from a decomposed query', () => {
    const groups = [{ key: 'hosts', options: [{ value: 'composed', label: 'Café' }] }]
    expect(
      filterSearchableSelectGroups(groups, 'Café'.normalize('NFD')).map((g) =>
        g.options.map((o) => o.value)
      )
    ).toEqual([['composed']])
  })
})
