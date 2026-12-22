import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'

const INITIAL_HISTORY = useAppStore.getState().browserUrlHistory
const URL = 'https://example.com/inbox'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  useAppStore.setState({ browserUrlHistory: [] })
})

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState({ browserUrlHistory: INITIAL_HISTORY })
})

describe('addBrowserHistoryEntry', () => {
  it('renames the row without counting a visit or refreshing recency when bump is false', () => {
    const { addBrowserHistoryEntry } = useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox')
    vi.setSystemTime(5_000)
    addBrowserHistoryEntry(URL, 'Inbox (3)', 'https://example.com/icon.png', { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({
        title: 'Inbox (3)',
        faviconUrl: 'https://example.com/icon.png',
        visitCount: 1,
        lastVisitedAt: 1_000
      })
    ])
  })

  it('keeps the same history array when a non-counting report changes nothing', () => {
    const { addBrowserHistoryEntry } = useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox', 'https://example.com/icon.png')
    const before = useAppStore.getState().browserUrlHistory
    addBrowserHistoryEntry(URL, 'Inbox', 'https://example.com/icon.png', { bump: false })
    addBrowserHistoryEntry(URL, 'Inbox', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toBe(before)
  })

  it('still files a page with no row when its first report does not count', () => {
    useAppStore.getState().addBrowserHistoryEntry(URL, 'Inbox', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({ title: 'Inbox', visitCount: 1 })
    ])
  })

  it('keeps a removed row removed until the page is visited again', () => {
    const { addBrowserHistoryEntry, removeBrowserHistoryEntry } = useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox')
    removeBrowserHistoryEntry(URL)
    addBrowserHistoryEntry(URL, 'Inbox (3)', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([])
    addBrowserHistoryEntry(URL, 'Inbox (4)')
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({ title: 'Inbox (4)', visitCount: 1 })
    ])
  })

  it('keeps cleared rows cleared until Undo restores them', () => {
    const { addBrowserHistoryEntry, clearBrowserHistory, restoreBrowserHistory } =
      useAppStore.getState()
    addBrowserHistoryEntry(URL, 'Inbox')
    const removed = clearBrowserHistory()
    addBrowserHistoryEntry(URL, 'Inbox (3)', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([])
    restoreBrowserHistory(removed)
    addBrowserHistoryEntry(URL, 'Inbox (4)', undefined, { bump: false })
    expect(useAppStore.getState().browserUrlHistory).toEqual([
      expect.objectContaining({ title: 'Inbox (4)', visitCount: 1 })
    ])
  })
})

describe('clearBrowserHistory with a partition', () => {
  it('keeps an identical imported visit when its only browser partition is cleared', () => {
    const s = useAppStore.getState()
    s.addBrowserHistoryEntry(URL, 'Inbox', undefined, { partition: 'P' })
    const imported = {
      url: URL,
      normalizedUrl: URL,
      title: 'Inbox',
      visitCount: 1,
      lastVisitedAt: 1000
    }
    expect(s.mergeBrowserHistoryEntries([imported])).toBe(1)
    expect(useAppStore.getState().browserUrlHistory[0]).toMatchObject({
      partitions: ['P'],
      hasUnscopedVisits: true
    })
    s.clearBrowserHistory(-Infinity, 'P')
    expect(useAppStore.getState().browserUrlHistory).toMatchObject([{ url: URL }])
  })

  it('clears only history attributed to the selected partition, retaining shared visits and documents', () => {
    const s = useAppStore.getState()
    const visit = (url: string, title: string, partition?: string): void =>
      s.addBrowserHistoryEntry(url, title, undefined, partition ? { partition } : undefined)
    visit('https://legacy.example', 'Legacy')
    visit('https://one.example', 'One', 'persist:one')
    visit('https://two.example', 'Two', 'persist:two')
    visit('https://shared.example', 'Shared', 'persist:one')
    visit('https://shared.example', 'Shared', 'persist:two')
    visit('https://legacy.example', 'Legacy', 'persist:one')
    const docs = useAppStore.getState().workspaceDocHistory
    const removed = useAppStore.getState().clearBrowserHistory(undefined, 'persist:one')
    expect(removed.browserUrlHistory.map((e) => e.title).sort()).toEqual([
      'Legacy',
      'One',
      'Shared'
    ])
    expect(removed.workspaceDocHistory).toEqual([])
    const titles = (): string[] =>
      useAppStore
        .getState()
        .browserUrlHistory.map((e) => e.title)
        .sort()
    expect(titles()).toEqual(['Legacy', 'Shared', 'Two'])
    expect(
      useAppStore.getState().browserUrlHistory.find((e) => e.title === 'Shared')?.partitions
    ).toEqual(['persist:two'])
    expect(useAppStore.getState().workspaceDocHistory).toBe(docs)
    useAppStore.getState().clearBrowserHistory(undefined, 'persist:two')
    expect(titles()).toEqual(['Legacy'])
  })
})
