import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { websitePageKey, type WebsitePageKey } from '#shared/browser/pinned-websites'

/** A paired browser has no browser of its own to show a website in. */
export const canPinWebsites = (): boolean => !isWebClientLocation() && isMainWindow()

type OpenPage = (pageKey: WebsitePageKey) => Promise<boolean>
let openPage: OpenPage | null = null

/** The page list registers how a page opens, so code below it can open one without importing it. */
export function registerWebsitePageOpener(open: OpenPage): void {
  openPage = open
}

export async function openWebsitePage(websiteId: string): Promise<void> {
  await openPage?.(websitePageKey(websiteId))
}
