import { describe, expect, it } from 'vitest'
import type { BrowserPageDocLocation } from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserAddressBarSuggestionValue,
  buildBrowserAddressBarSuggestions,
  findBrowserAddressBarSuggestionIndex
} from './browser-address-bar-suggestions'
import { splitUnfocusedBrowserAddress } from './browser-address-display'

it('selects the exact workspace document when two suggestions share a path', () => {
  const filePath = '/srv/app/report.html'
  const first: BrowserPageDocLocation = {
    kind: 'workspace-doc',
    worktreeId: 'a::/srv/app',
    filePath
  }
  const second: BrowserPageDocLocation = {
    kind: 'workspace-doc',
    worktreeId: 'b::/srv/app',
    filePath
  }
  const suggestions = buildBrowserAddressBarSuggestions({
    value: 'report',
    browserUrlHistory: [],
    workspaceDocHistory: [
      { docLocation: first, title: 'Report', lastVisitedAt: 2, visitCount: 1 },
      { docLocation: second, title: 'Report', lastVisitedAt: 1, visitCount: 1 }
    ]
  })
  const [, rowA, rowB] = suggestions
  expect([rowA.url, rowB.url]).toEqual([filePath, filePath])
  const valueA = browserAddressBarSuggestionValue(rowA)
  const valueB = browserAddressBarSuggestionValue(rowB)
  expect(valueA).not.toBe(valueB)
  expect(
    suggestions[findBrowserAddressBarSuggestionIndex(suggestions, valueA)].docLocation
  ).toEqual(first)
  expect(
    suggestions[findBrowserAddressBarSuggestionIndex(suggestions, valueB)].docLocation
  ).toEqual(second)
})

describe('splitUnfocusedBrowserAddress', () => {
  it('keeps the scheme for non-loopback http pages, other schemes, credentialed URLs, and raw drafts', () => {
    expect(splitUnfocusedBrowserAddress('http://bank.example.com/login')).toBeNull()
    expect(splitUnfocusedBrowserAddress('http://localhost.example.com/login')).toBeNull()
    expect(splitUnfocusedBrowserAddress('http://0.0.0.0:5173/panes')).toBeNull()
    expect(splitUnfocusedBrowserAddress('file:///Users/dev/index.html')).toBeNull()
    expect(splitUnfocusedBrowserAddress('data:text/html,<h1>Hello</h1>')).toBeNull()
    expect(splitUnfocusedBrowserAddress('about:blank')).toBeNull()
    expect(splitUnfocusedBrowserAddress('chrome://settings')).toBeNull()
    expect(splitUnfocusedBrowserAddress('https://user:secret@example.com/admin')).toBeNull()
    expect(splitUnfocusedBrowserAddress('')).toBeNull()
    expect(splitUnfocusedBrowserAddress('localhost:5173/panes')).toBeNull()
    expect(splitUnfocusedBrowserAddress(' http://localhost:5173/panes')).toBeNull()
  })
})
