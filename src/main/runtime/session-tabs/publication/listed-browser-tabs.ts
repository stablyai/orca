import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { buildListedBrowserTabsByPageId } from '../../session-lifecycle/projection/headless-browser-tab-persisted-props'
import { toWireWorkspaceId, windowOwns } from '../person/person-workspace-target'
import type { SessionTabListsDeps } from './session-tab-lists-contract'

/** Every browser tab clients see: running pages and saved tabs whose page starts on first consume. */
export function listedBrowserTabsByPageId(
  { host, browser }: Pick<SessionTabListsDeps, 'host' | 'browser'>,
  list: string,
  readEngineTabs?: Parameters<typeof buildListedBrowserTabsByPageId>[0]['readEngineTabs']
): Map<string, BrowserTabInfo> {
  // A teammate's own workspace's pages run in its Home and are listed under it, after no engine tab.
  const worktreeId = toWireWorkspaceId(list)
  return buildListedBrowserTabsByPageId({
    worktreeId,
    includeEngineTabs: windowOwns(list),
    liveTabs: browser.agentBrowserBridge?.tabList?.(worktreeId).tabs ?? [],
    clientPages: getRuntimeBrowserPageRegistry(host.service).everyPage(list),
    unstartedTabs: browser.serveBrowserTabs.listUnstarted(worktreeId),
    readEngineTabs
  })
}
