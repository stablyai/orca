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
    const decomposedLatin = 'Café'.normalize('NFD')
    const decomposedKorean = '한글'.normalize('NFD')
    const decomposedJapanese = 'ガイド'.normalize('NFD')
    const nfdEntries: BrowserHistoryEntry[] = [
      {
        url: 'https://example.com/latin',
        normalizedUrl: 'https://example.com/latin',
        title: `${decomposedLatin} Notes`,
        lastVisitedAt: 0,
        visitCount: 1
      },
      {
        url: 'https://example.com/korean',
        normalizedUrl: 'https://example.com/korean',
        title: `${decomposedKorean} 문서`,
        lastVisitedAt: 0,
        visitCount: 1
      },
      {
        url: 'https://example.com/japanese',
        normalizedUrl: 'https://example.com/japanese',
        title: `東京${decomposedJapanese}`,
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfdEntries, 'café')).toEqual(['title'])
    expect(tiersForHistory(nfdEntries, 'cafe')).toEqual(['title'])
    expect(tiersForHistory(nfdEntries, '한글')).toEqual(['title'])
    expect(tiersForHistory(nfdEntries, 'ガイド')).toEqual(['title'])

    const nfcTitle: BrowserHistoryEntry[] = [
      {
        url: 'https://example.com/',
        normalizedUrl: 'https://example.com/',
        title: 'Café Notes',
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfcTitle, decomposedLatin)).toEqual(['title'])

    const nfdDocPath: BrowserHistoryEntry[] = [
      {
        url: `/Users/me/${decomposedKorean}/${decomposedLatin}/report.html`,
        normalizedUrl: `/Users/me/${decomposedKorean}/${decomposedLatin}/report.html`,
        title: 'Report',
        lastVisitedAt: 0,
        visitCount: 1
      }
    ]
    expect(tiersForHistory(nfdDocPath, '/users/me/한글/café/report')).toEqual(['host-prefix'])
    expect(tiersForHistory(nfdDocPath, 'café/report')).toEqual(['url-tail'])
    expect(tiersForHistory(nfdDocPath, 'café/report', false)).toEqual([])
  })
})
