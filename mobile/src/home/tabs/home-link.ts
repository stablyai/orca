import type { HomeTabId } from './home-tabs'

export type HomeLinkParams = { tab?: string; host?: string }

/** Numbers the links handed to a page drawing Home; a tab without one is only the tab a launch reopens. */
export const HOME_LINK_ROUTE_PARAM = 'link'

export type OpenHomeLink = (tab: HomeTabId, hostId: string | null) => void
