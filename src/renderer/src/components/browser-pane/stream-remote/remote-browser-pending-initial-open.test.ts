import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearRemoteBrowserPendingInitialOpen,
  isRemoteBrowserInitialOpenUrl,
  isRemoteBrowserPendingInitialOpen,
  markRemoteBrowserPendingInitialOpen
} from './remote-browser-pending-initial-open'

describe('remote browser pending initial open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    clearRemoteBrowserPendingInitialOpen('page-1')
    vi.useRealTimers()
  })

  it('only marks http(s) addresses a server page was asked to open', () => {
    expect(isRemoteBrowserInitialOpenUrl('https://example.com/docs')).toBe(true)
    expect(isRemoteBrowserInitialOpenUrl('http://localhost:3000')).toBe(true)
    expect(isRemoteBrowserInitialOpenUrl(undefined)).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('about:blank')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('data:text/html,')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('javascript:alert(1)')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('file:///etc/hosts')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('not a url at all')).toBe(false)
  })

  it('holds until cleared or 20s after the latest mark', () => {
    markRemoteBrowserPendingInitialOpen('page-1')
    vi.advanceTimersByTime(15_000)
    markRemoteBrowserPendingInitialOpen('page-1')
    vi.advanceTimersByTime(19_999)
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    markRemoteBrowserPendingInitialOpen('page-1')
    clearRemoteBrowserPendingInitialOpen('page-1')
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
