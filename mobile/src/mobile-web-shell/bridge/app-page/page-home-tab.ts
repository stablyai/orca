/** The Home tab this launch reopens, as a route param the app names once. */
export const HOME_TAB_ROUTE_PARAM = 'tab'

let homeTab: string | null = null

export function publishPageHomeTab(tab: string | null): void {
  homeTab = tab
}

export function readPageHomeTab(): string | null {
  return homeTab
}
