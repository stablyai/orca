import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  adoptShellBrowserViewModesSnapshot,
  BROWSER_VIEW_MODES_STORAGE_KEY,
  clearMobileBrowserViewModeState,
  getInitialMobileBrowserViewMode,
  markPhoneOpenedBrowserPage,
  parseStoredMobileBrowserViewModes,
  reloadMobileBrowserViewModes,
  saveMobileBrowserViewMode
} from './mobile-browser-view-mode-state'

beforeEach(async () => {
  await AsyncStorage.removeItem(BROWSER_VIEW_MODES_STORAGE_KEY)
  clearMobileBrowserViewModeState()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await AsyncStorage.removeItem(BROWSER_VIEW_MODES_STORAGE_KEY)
  clearMobileBrowserViewModeState()
})

describe('mobile browser view mode defaults and persistence', () => {
  it('defaults tablet tabs to web even when opened on-device or from local HTML while keeping phone defaults', () => {
    markPhoneOpenedBrowserPage('wt-1', 'page-opened')
    expect(getInitialMobileBrowserViewMode('wt-1', 'page-opened', 'https://example.com')).toBe(
      'mobile'
    )
    expect(getInitialMobileBrowserViewMode('wt-1', 'page-html', 'file:///tmp/report.html')).toBe(
      'mobile'
    )
    expect(getInitialMobileBrowserViewMode('wt-1', 'page-desktop', 'https://example.com')).toBe(
      'web'
    )
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-opened', 'https://example.com', {
        isTablet: true
      })
    ).toBe('web')
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-html', 'file:///tmp/report.html', {
        isTablet: true
      })
    ).toBe('web')
  })

  it('persists per-page choices across simulated restarts with LRU-40 eviction', async () => {
    for (let i = 1; i <= 45; i += 1) {
      await saveMobileBrowserViewMode('wt-1', `page-${i}`, i % 2 === 0 ? 'mobile' : 'web')
    }
    clearMobileBrowserViewModeState()
    await reloadMobileBrowserViewModes()
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-2', 'https://example.com', { isTablet: true })
    ).toBe('web')
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-6', 'https://example.com', { isTablet: true })
    ).toBe('mobile')
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-44', 'https://example.com', { isTablet: true })
    ).toBe('mobile')
  })

  it('merges an early toggle over a slower cold-start hydration without losing stored pages', async () => {
    await AsyncStorage.setItem(
      BROWSER_VIEW_MODES_STORAGE_KEY,
      JSON.stringify([
        ['wt-1:page-old', 'mobile'],
        ['wt-1:page-toggled', 'web']
      ])
    )
    clearMobileBrowserViewModeState()
    let resolveRead!: (value: string | null) => void
    const realGet = AsyncStorage.getItem.bind(AsyncStorage)
    vi.spyOn(AsyncStorage, 'getItem').mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveRead = r
        })
    )

    const hydration = reloadMobileBrowserViewModes()
    const write = saveMobileBrowserViewMode('wt-1', 'page-toggled', 'mobile')
    await Promise.resolve()
    resolveRead(await realGet(BROWSER_VIEW_MODES_STORAGE_KEY))
    await Promise.all([hydration, write])

    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-toggled', 'https://example.com', {
        isTablet: true
      })
    ).toBe('mobile')
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-old', 'https://example.com', { isTablet: true })
    ).toBe('mobile')
  })

  it('ignores malformed stored payloads safely', () => {
    expect(parseStoredMobileBrowserViewModes('{bad json')).toEqual([])
    expect(
      parseStoredMobileBrowserViewModes(
        JSON.stringify([
          ['wt:p1', 'mobile'],
          ['', 'web'],
          ['wt:p2', 'bad'],
          ['wt:p3', 'web']
        ])
      )
    ).toEqual([
      ['wt:p1', 'mobile'],
      ['wt:p3', 'web']
    ])
  })

  it('never reverts in-session toggles when a stale shell snapshot re-delivers on remount or resume', async () => {
    const initSnapshot = JSON.stringify([['wt-1:page-1', 'mobile']])
    // Render-1 synchronous shell read before adoption sees persisted choice.
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-1', 'https://example.com', {
        isTablet: true,
        storedRaw: initSnapshot
      })
    ).toBe('mobile')

    adoptShellBrowserViewModesSnapshot(initSnapshot)
    await saveMobileBrowserViewMode('wt-1', 'page-1', 'web')
    // Simulated remount / foreground refresh delivers the same init snapshot again.
    adoptShellBrowserViewModesSnapshot(initSnapshot)
    expect(
      getInitialMobileBrowserViewMode('wt-1', 'page-1', 'https://example.com', {
        isTablet: true,
        storedRaw: initSnapshot
      })
    ).toBe('web')
  })

  it('preserves stored choices after a failed startup read and merges out-of-band saves from other pages', async () => {
    await AsyncStorage.setItem(
      BROWSER_VIEW_MODES_STORAGE_KEY,
      JSON.stringify([['wt-1:page-existing', 'mobile']])
    )
    clearMobileBrowserViewModeState()

    // Startup read fails, then a toggle runs while storage is temporarily failing: must not erase existing entries.
    vi.spyOn(AsyncStorage, 'getItem')
      .mockRejectedValueOnce(new Error('storage busy'))
      .mockRejectedValueOnce(new Error('storage busy'))
    await reloadMobileBrowserViewModes()
    await saveMobileBrowserViewMode('wt-1', 'page-a', 'mobile')
    expect(
      parseStoredMobileBrowserViewModes(await AsyncStorage.getItem(BROWSER_VIEW_MODES_STORAGE_KEY))
    ).toEqual([['wt-1:page-existing', 'mobile']])

    // Another WebView page saves page-b out of band, then this page saves page-c: all entries survive.
    await AsyncStorage.setItem(
      BROWSER_VIEW_MODES_STORAGE_KEY,
      JSON.stringify([
        ['wt-1:page-existing', 'mobile'],
        ['wt-1:page-b', 'mobile']
      ])
    )
    await saveMobileBrowserViewMode('wt-1', 'page-c', 'web')
    const persisted = parseStoredMobileBrowserViewModes(
      await AsyncStorage.getItem(BROWSER_VIEW_MODES_STORAGE_KEY)
    )
    expect(persisted).toEqual(
      expect.arrayContaining([
        ['wt-1:page-existing', 'mobile'],
        ['wt-1:page-b', 'mobile'],
        ['wt-1:page-a', 'mobile'],
        ['wt-1:page-c', 'web']
      ])
    )
  })
})
