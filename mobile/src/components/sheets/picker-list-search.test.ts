import { describe, expect, it } from 'vitest'
import { filterPickerItems } from './picker-list-search'

describe('filterPickerItems', () => {
  it('ranks label matches above detail-only matches across multi-word queries', () => {
    const items = [
      { id: 'console', label: 'web-console', detail: 'acme/docs-console' },
      { id: 'docs', label: 'docs-site', detail: 'acme/docs-site' },
      { id: 'mobile', label: 'mobile-app', detail: 'acme/mobile-app' }
    ]

    expect(filterPickerItems(items, 'docs').map((item) => item.id)).toEqual(['docs', 'console'])
    expect(filterPickerItems(items, 'acme site').map((item) => item.id)).toEqual(['docs'])
  })

  it('matches NFC and NFD Unicode spellings across label and detail', () => {
    const nfdKorean = '한글프로젝트'.normalize('NFD')
    const nfdAccent = 'café-api'.normalize('NFD')
    const items = [
      { id: 'ko', label: nfdKorean, detail: 'team/korean' },
      { id: 'cafe', label: 'api', detail: `team/${nfdAccent}` }
    ]

    expect(filterPickerItems(items, '한글').map((item) => item.id)).toEqual(['ko'])
    expect(filterPickerItems(items, 'café api').map((item) => item.id)).toEqual(['cafe'])
  })
})
