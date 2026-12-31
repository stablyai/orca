import { readPageComputers } from '../../mobile-web-shell/bridge/app-page/page-computers'
import { readPageHomeTab } from '../../mobile-web-shell/bridge/app-page/page-home-tab'

// The app keeps the place to reopen; a page only says which Home tab is showing and starts on the one it is given.
let taken = false

export function takeLaunchHomeTab(): Promise<string | null> {
  const tab = taken ? null : readPageHomeTab()
  taken = true
  return Promise.resolve(tab)
}

export function recordHomeTab(tab: string): void {
  void readPageComputers()
    ?.act({ action: 'home-tab', tab })
    .catch(() => undefined)
}

export function useReopenedTrail(): string[] | undefined {
  return undefined
}

export function useRecordedPageSession(): (href: string) => void {
  return () => {}
}
