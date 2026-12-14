import { describe, expect, it } from 'vitest'
import { selectBulkCloseTabs } from './mobile-tab-close-selection'

describe('selectBulkCloseTabs', () => {
  it('keeps a pinned side chat open and closes it once the host publishes it unpinned', () => {
    const tabs = (sidePinned: boolean) => [
      { id: 'home', isPinned: true },
      { id: 'side', isPinned: sidePinned },
      { id: 'other', isPinned: false },
      { id: 'anchor', isPinned: false }
    ]
    expect(selectBulkCloseTabs(tabs(true), 'anchor').map((tab) => tab.id)).toEqual(['other'])
    expect(selectBulkCloseTabs(tabs(false), 'anchor').map((tab) => tab.id)).toEqual([
      'side',
      'other'
    ])
  })
})
