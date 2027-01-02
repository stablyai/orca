import { createContext, type ReactNode } from 'react'

/** What a pinned website's page changes in the browser's own chrome. Null in every browser tab. */
export type WebsiteChrome = {
  /** The site's icon and name, before Back. */
  leading: ReactNode
  /** The site's own actions, first in the ⋯ menu. */
  menuItems: ReactNode
  /** The one-time sign-in guide, under the toolbar. */
  banner: ReactNode
}

export const WebsiteChromeContext = createContext<WebsiteChrome | null>(null)
