import {
  isBrowserEvalOriginId,
  type BrowserEvalAtOriginParams
} from '#shared/browser/automation/browser-eval-origin'
import { BrowserError } from '../../browser-error'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import type { ResolvedBrowserCommandTarget } from './agent-browser-command-target'

export function findOriginEvalPage(
  params: BrowserEvalAtOriginParams,
  tabs: ReadonlyMap<string, number>,
  getWebContents: (id: number) => Electron.WebContents | null
): ResolvedBrowserCommandTarget & { url: string } {
  const expectedOrigin = params.expectOrigin.replace(/\/$/, '')
  let selected: (ResolvedBrowserCommandTarget & { url: string }) | undefined
  for (const [browserPageId, webContentsId] of tabs) {
    const wc = getWebContents(webContentsId)
    if (
      !wc ||
      wc.isCrashed() ||
      browserSessionRegistry.profileIdForSession(wc.session) !== params.expectProfileId
    ) {
      continue
    }
    const url = wc.getURL()
    const observed = URL.parse(url)
    if (observed?.protocol !== 'https:' || observed.origin !== expectedOrigin) {
      continue
    }
    if (selected) {
      throw new BrowserError('browser_eval_page_ambiguous', 'More than one local tab matches.', {
        mayHaveStarted: false
      })
    }
    selected = { browserPageId, webContentsId, url }
  }
  // Count matching tabs before checking the receipt ID format.
  if (!selected || !isBrowserEvalOriginId(selected.browserPageId)) {
    throw new BrowserError('browser_eval_page_not_found', 'No local tab matches.', {
      mayHaveStarted: false
    })
  }
  return selected
}
