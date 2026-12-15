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
  return matchBrowserHistory({
    includeUrlTail,
    limit: 5,
    now: 0,
    prepared: prepareBrowserHistoryEntries(githubHistory),
    query
  }).map((match) => match.tier)
}

describe('matchBrowserHistory', () => {
  it('ranks a query typed with www. by host, like one typed without it', () => {
    expect(tiersFor('github')).toEqual(['host-prefix'])
    expect(tiersFor('www.github')).toEqual(['host-prefix'])
    expect(tiersFor('www.github.com', false)).toEqual(['host-prefix'])
  })
})
