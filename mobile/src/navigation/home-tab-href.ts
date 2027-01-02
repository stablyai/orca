import { HOME_TAB_ROUTE_PARAM } from '../mobile-web-shell/bridge/app-page/page-home-tab'

export const homeTabHref = (tab: string): `/?${string}` => `/?${HOME_TAB_ROUTE_PARAM}=${tab}`

/** The tab a Home href asks for; null for any other href. */
export function homeTabOfHref(href: string): string | null {
  const [path, query] = href.split('?')
  return path === '/' ? new URLSearchParams(query).get(HOME_TAB_ROUTE_PARAM) : null
}
