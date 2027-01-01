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

/** Whether this Home is the one on screen: one drawn behind it, to take its place, is refused its tab. */
export async function isHomeInView(tab: string): Promise<boolean> {
  const said = await readPageComputers()
    ?.act({ action: 'home-tab', tab })
    .catch(() => undefined)
  return said?.done !== false
}

export function useReopenedTrail(): string[] | undefined {
  return undefined
}

export function useRecordedPageSession(): (href: string) => void {
  return () => {}
}
