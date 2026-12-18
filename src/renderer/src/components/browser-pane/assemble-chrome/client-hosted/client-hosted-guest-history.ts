import type { BrowserGuestMetadata } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-metadata'

type GuestReportKind = BrowserGuestMetadata['kind']

export function reportsGuestUrl(kind: GuestReportKind): boolean {
  return kind === 'navigation' || kind === 'in-page' || kind === 'stop' || kind === 'snapshot'
}

export function createGuestHistoryVisitCounter(): (kind: GuestReportKind, url: string) => boolean {
  let committedUrl: string | null = null
  return (kind, url) => {
    const visit = kind === 'navigation' || (kind === 'in-page' && url !== committedUrl)
    committedUrl = url
    return visit
  }
}
