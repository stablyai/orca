import { describe, expect, it } from 'vitest'
import type { BrowserGuestMetadata } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-metadata'
import { createGuestHistoryVisitCounter } from './client-hosted-guest-history'

type Report = [BrowserGuestMetadata['kind'], string]

function countVisits(reports: Report[]): boolean[] {
  const countsVisit = createGuestHistoryVisitCounter()
  return reports.map(([kind, url]) => countsVisit(kind, url))
}

describe('client-hosted guest history visits', () => {
  it('counts a load once and not the title reports that follow', () => {
    expect(
      countVisits([
        ['navigation', 'https://a.test/inbox'],
        ['title', 'https://a.test/inbox'],
        ['stop', 'https://a.test/inbox'],
        ['title', 'https://a.test/inbox']
      ])
    ).toEqual([true, false, false, false])
  })

  it('counts an in-page route change but not a same-URL in-page report', () => {
    expect(
      countVisits([
        ['navigation', 'https://a.test/inbox'],
        ['in-page', 'https://a.test/inbox'],
        ['in-page', 'https://a.test/sent'],
        ['title', 'https://a.test/sent']
      ])
    ).toEqual([true, false, true, false])
  })

  it('counts a reload of the same URL', () => {
    expect(
      countVisits([
        ['navigation', 'https://a.test/'],
        ['navigation', 'https://a.test/']
      ])
    ).toEqual([true, true])
  })
})
