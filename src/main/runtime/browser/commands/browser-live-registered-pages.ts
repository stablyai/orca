import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import { liveBrowserGuest } from '../../../browser/guest-lifecycle/live-browser-guest'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'
import { BrowserError } from '../../../browser/browser-error'

export function hasLiveRegisteredBrowserTab(
  bridge: AgentBrowserBridge,
  worktreeId: string | undefined
): boolean {
  for (const [, webContentsId] of bridge.getRegisteredTabs(worktreeId)) {
    if (liveBrowserGuest(webContentsId)) {
      return true
    }
  }
  return false
}

export function hasLiveRegisteredBrowserPage(
  bridge: AgentBrowserBridge,
  worktreeId: string | undefined,
  browserPageId: string
): boolean {
  const webContentsId = bridge.getRegisteredPageWebContentsId(browserPageId, worktreeId)
  if (webContentsId == null) {
    return false
  }
  return liveBrowserGuest(webContentsId) !== null
}

export function hasListedHostBrowserPage(
  host: Pick<RuntimeBrowserCommandHost, 'readBrowserTabBar'>,
  worktreeId: string | undefined,
  browserPageId: string
): boolean | undefined {
  return host
    .readBrowserTabBar?.(worktreeId)
    ?.some((page) => !page.clientHosted && page.browserPageId === browserPageId)
}

/** No window lists the page and it is not still opening (an opening page is listed nowhere yet). */
export function browserPageUnlisted(
  host: Pick<RuntimeBrowserCommandHost, 'readBrowserTabBar' | 'serveBrowserTabs'>,
  worktreeId: string | undefined,
  browserPageId: string
): boolean {
  return (
    host.serveBrowserTabs?.isStarting(browserPageId) !== true &&
    hasListedHostBrowserPage(host, worktreeId, browserPageId) === false
  )
}

export function browserPageNotFound(browserPageId: string, worktreeId?: string): BrowserError {
  const where = worktreeId ? ' in this worktree' : ''
  return new BrowserError(
    'browser_tab_not_found',
    `Browser page ${browserPageId} was not found${where}`
  )
}
