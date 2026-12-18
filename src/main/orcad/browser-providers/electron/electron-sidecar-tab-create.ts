import { randomUUID } from 'node:crypto'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'
import { SidecarBrowserPageResult } from './electron-sidecar-tab-schemas'
import {
  publishSidecarCreatedTab,
  SIDECAR_CREATE_STRIPPED_KEYS
} from './electron-sidecar-session-tabs'

export async function createSidecarTab(input: {
  host: RuntimeBrowserCommandHost
  tabs: ElectronSidecarTabRegistry
  worktreeId?: string
  original: Record<string, unknown>
  caller: unknown
  canStream: boolean
  params: Record<string, unknown>
  request: (params: Record<string, unknown>) => Promise<unknown>
  close: (pageId: string) => Promise<void>
}): Promise<{ browserPageId: string }> {
  const { host, tabs, worktreeId, original, params } = input
  const requestedId = typeof original.page === 'string' ? original.page : undefined
  if (requestedId && tabs.find(requestedId)) {
    tabs.require(requestedId, worktreeId)
    return { browserPageId: requestedId }
  }

  // Only the parent owns placement and public IDs. The sidecar mints its own page ID.
  delete params.page
  params.placement = { kind: 'server' }
  SIDECAR_CREATE_STRIPPED_KEYS.forEach((key) => delete params[key])
  const url = typeof original.url === 'string' ? original.url : 'about:blank'
  const profileId = typeof original.profileId === 'string' ? original.profileId : undefined
  const start = async (pageId?: string) => {
    const created = SidecarBrowserPageResult.parse(await input.request(params))
    const page = tabs.register(created.browserPageId, pageId, worktreeId, { url, profileId })
    return { ...created, browserPageId: page.publicPageId }
  }
  if (!worktreeId || !input.canStream) {
    return start(requestedId)
  }

  // Paired desktops reconcile their provisional page against the host layout on the create reply.
  const pageId = requestedId ?? randomUUID()
  const created = host.serveBrowserTabs
    ? await host.serveBrowserTabs.openThenStart(
        {
          worktreeId,
          pageId,
          url,
          title: '',
          profileId,
          groupId: typeof original.targetGroupId === 'string' ? original.targetGroupId : undefined,
          afterTabId: typeof original.afterTabId === 'string' ? original.afterTabId : undefined,
          browserTabId:
            typeof original.browserTabId === 'string' ? original.browserTabId : undefined
        },
        () => start(pageId),
        input.close
      )
    : await start(requestedId)
  tabs.require(created.browserPageId, worktreeId)
  await publishSidecarCreatedTab(host, worktreeId, created.browserPageId, original, input.caller)
  return created
}
