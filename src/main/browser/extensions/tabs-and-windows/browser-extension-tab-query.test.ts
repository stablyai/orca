/// <reference types="chrome" />
import { describe, expect, it } from 'vitest'
import { matchesDiscardedTabNativeQuery, matchesOrcaTabQuery } from './browser-extension-tab-query'

const sleepingTab: chrome.tabs.Tab = {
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
  title: 'Inbox'
}

function matchesSleepingTabTitle(title: string, pattern: string): boolean {
  return matchesDiscardedTabNativeQuery({ ...sleepingTab, title }, { title: pattern })
}

describe('matchesDiscardedTabNativeQuery url and title', () => {
  it('matches a sleeping tab title with Chrome pattern rules', () => {
    expect(matchesSleepingTabTitle('Inbox (7)', 'Inbox (?)')).toBe(true)
    expect(matchesSleepingTabTitle('Inbox (12)', 'Inbox (?)')).toBe(false)
  })

  it('treats an empty url list or an empty title as no filter, as Chrome does', () => {
    expect(matchesDiscardedTabNativeQuery(sleepingTab, { url: [] })).toBe(true)
    expect(matchesSleepingTabTitle('Inbox', '')).toBe(true)
  })
})

describe('matchesOrcaTabQuery windowId', () => {
  const tab: chrome.tabs.Tab = {
    id: 12,
    index: 0,
    windowId: 1,
    active: true,
    highlighted: true,
    selected: true,
    pinned: false,
    discarded: false,
    autoDiscardable: true,
    incognito: false,
    groupId: -1
  }
  const context = {
    callerWindowId: 1,
    lastFocusedWindowId: 1,
    windowTypeById: new Map([[1, 'normal']])
  }

  it('treats WINDOW_ID_NONE as no window filter, as Chrome does', () => {
    expect(matchesOrcaTabQuery(tab, { active: true, windowId: -1 }, context)).toBe(true)
    expect(matchesOrcaTabQuery(tab, { active: true, windowId: -2 }, context)).toBe(true)
    expect(matchesOrcaTabQuery(tab, { active: true, windowId: 2 }, context)).toBe(false)
  })
})
