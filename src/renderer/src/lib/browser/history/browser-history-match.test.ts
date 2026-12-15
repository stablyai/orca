import { describe, expect, it } from 'vitest'
import type { BrowserHistoryEntry } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { matchBrowserHistory, prepareBrowserHistoryEntries } from './browser-history-match'

const githubHistory: BrowserHistoryEntry[] = [
  {
    url: 'https://www.github.com/',
    normalizedUrl: 'https://www.github.com/',
    title: 'GitHub',
    lastVisitedAt: 0,
    visitCount: 1
  }
]

function tiersFor(query: string, includeUrlTail = true): string[] {
  return tiersForHistory(githubHistory, query, includeUrlTail)
}

function tiersForHistory(
  history: BrowserHistoryEntry[],
  query: string,
  includeUrlTail = true
): string[] {
  return matchBrowserHistory({
    includeUrlTail,
    limit: 5,
    now: 0,
    prepared: prepareBrowserHistoryEntries(history),
    query
  }).map((match) => match.tier)
}

describe('matchBrowserHistory', () => {
  it('ranks a query typed with www. by host, like one typed without it', () => {
    expect(tiersFor('github')).toEqual(['host-prefix'])
    expect(tiersFor('www.github')).toEqual(['host-prefix'])
    expect(tiersFor('www.github.com', false)).toEqual(['host-prefix'])
  })

  it('matches decomposed titles and workspace paths typed composed, and vice versa', () => {
    const decomposed = 'Café'.normalize('NFD')
    const nfdTitle: BrowserHistoryEntry[] = [
      {
        url: 'https://example.com/',
        normalizedUrl: 'https://example.com/',
        title: `${decomposed} Notes`,
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfdTitle, 'café')).toEqual(['title'])

    const nfcTitle: BrowserHistoryEntry[] = [
      {
        url: 'https://example.com/',
        normalizedUrl: 'https://example.com/',
        title: 'Café Notes',
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfcTitle, decomposed)).toEqual(['title'])

    const nfdDocPath: BrowserHistoryEntry[] = [
      {
        url: `/Users/me/${decomposed}/report.html`,
        normalizedUrl: `/Users/me/${decomposed}/report.html`,
        title: 'Report',
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfdDocPath, '/users/me/café/report')).toEqual(['host-prefix'])
  })
})
