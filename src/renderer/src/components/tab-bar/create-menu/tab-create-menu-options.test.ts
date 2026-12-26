import { describe, expect, it } from 'vitest'
import {
  findMatchingTabCreateMenuOptions,
  type TabCreateMenuOption
} from './tab-create-menu-options'

function matchingIds(query: string, options: readonly TabCreateMenuOption[]): string[] {
  return findMatchingTabCreateMenuOptions(query, options).map((option) => option.id)
}

describe('findMatchingTabCreateMenuOptions', () => {
  it('matches a Turkish query typed with an uppercase dotted I', () => {
    const options: TabCreateMenuOption[] = [
      {
        id: 'new-simulator',
        kind: 'new-simulator',
        label: 'Yeni Mobil Emülatör',
        keywords: ['mobil', 'iphone']
      }
    ]
    expect(matchingIds('MOBİL', options)).toEqual(['new-simulator'])
    expect(matchingIds('İPHONE', options)).toEqual(['new-simulator'])
  })

  it('recomposes the marks left on a dotted i once its dot is dropped', () => {
    const options: TabCreateMenuOption[] = [
      { id: 'new-terminal', kind: 'new-terminal', label: 'Ki\u0307\u0301lo', keywords: [] }
    ]
    expect(matchingIds('k\u00edlo', options)).toEqual(['new-terminal'])
  })
})
