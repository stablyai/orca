import { describe, expect, it } from 'vitest'
import type { BrowserHistoryEntry } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { matchBrowserHistory, prepareBrowserHistoryEntries } from './browser-history-match'

const history: BrowserHistoryEntry[] = [
  {
    url: 'https://github.com/stablyai/orca/releases',
    normalizedUrl: 'https://github.com/stablyai/orca/releases',
    title: 'Releases · stablyai/orca',
    lastVisitedAt: 0,
    visitCount: 3
  },
  {
    url: 'https://www.example.com/docs/guide',
    normalizedUrl: 'https://www.example.com/docs/guide',
    title: 'Guide',
    lastVisitedAt: 0,
    visitCount: 1
  }
]

function tiersFor(query: string, includeUrlTail = false): string[] {
  return matchBrowserHistory({
    includeUrlTail,
    limit: 5,
    now: 0,
    prepared: prepareBrowserHistoryEntries(history),
    query
  }).map((match) => match.tier)
}

describe('matchBrowserHistory scheme-less visible addresses', () => {
  it('matches a displayed address with its path when the omnibox omits URL-tail hits', () => {
    expect(tiersFor('github.com/stablyai/orca/releases')).toEqual(['host-prefix'])
  })

  it('matches a www address typed with or without www including its path', () => {
    expect(tiersFor('www.example.com/docs/guide')).toEqual(['host-prefix'])
    expect(tiersFor('example.com/docs/guide')).toEqual(['host-prefix'])
  })

  it('still drops a path-only match from the omnibox but keeps it in the address bar', () => {
    expect(tiersFor('stablyai/orca/releases')).toEqual([])
    expect(tiersFor('stablyai/orca/releases', true)).toEqual(['url-tail'])
  })

  it('keeps matching full URLs with their scheme', () => {
    expect(tiersFor('https://github.com/stablyai/orca/releases')).toEqual(['host-prefix'])
  })
})
