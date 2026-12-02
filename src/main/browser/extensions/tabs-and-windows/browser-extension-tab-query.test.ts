/// <reference types="chrome" />
import { describe, expect, it } from 'vitest'
import { matchesDiscardedTabNativeQuery } from './browser-extension-tab-query'

function matchesSleepingTabTitle(title: string, pattern: string): boolean {
  const tab: chrome.tabs.Tab = {
    id: 12,
    index: 0,
    windowId: 1,
    active: false,
    highlighted: false,
    selected: false,
    pinned: false,
    discarded: true,
    autoDiscardable: true,
    incognito: false,
    groupId: -1,
    url: 'https://mail.example.com/inbox',
    title
  }
  return matchesDiscardedTabNativeQuery(tab, { title: pattern })
}

describe('matchesDiscardedTabNativeQuery title', () => {
  it('matches a sleeping tab title with Chrome pattern rules', () => {
    expect(matchesSleepingTabTitle('Inbox (7)', 'Inbox (?)')).toBe(true)
    expect(matchesSleepingTabTitle('Inbox (12)', 'Inbox (?)')).toBe(false)
  })
})
