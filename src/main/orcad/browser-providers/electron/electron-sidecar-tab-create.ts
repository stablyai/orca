// A streamed sidecar tab is written into main's layout before its page starts, as an in-process
// server page is: frame-drawn desktops draw only what the layout lists.
import { randomUUID } from 'node:crypto'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { OpenedServeBrowserPage } from '../../../runtime/browser/headless/serve-browser-page-open'
import type { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'
import { SidecarBrowserPageResult } from './electron-sidecar-tab-schemas'
import {
  publishSidecarCreatedTab,
  SIDECAR_CREATE_STRIPPED_KEYS
} from './electron-sidecar-session-tabs'

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

/** Readies a create for the sidecar; a page it already runs answers at once instead. */
export function prepareSidecarCreateParams(
  params: Record<string, unknown>,
  tabs: ElectronSidecarTabRegistry,
  requestedPageId: string | undefined,
  worktreeId: string | undefined
): { browserPageId: string } | null {
  if (requestedPageId) {
    if (tabs.find(requestedPageId)) {
      tabs.require(requestedPageId, worktreeId)
      return { browserPageId: requestedPageId }
    }
    // Sidecars mint their own IDs; the registry maps the caller's ID to the sidecar's.
    delete params.page
  }
  // The sidecar opens an offscreen server page; main's layout, not the sidecar, places its tab.
  params.placement = { kind: 'server' }
  SIDECAR_CREATE_STRIPPED_KEYS.forEach((key) => delete params[key])
  return null
}

export async function createElectronSidecarTab(input: {
  host: RuntimeBrowserCommandHost
  tabs: ElectronSidecarTabRegistry
  worktreeId: string | undefined
  requestedPageId: string | undefined
  /** The caller's params, before the sidecar request strips layout placement from them. */
  original: Record<string, unknown>
  rawCaller: unknown
  canStream: boolean
  /** Sends the create to the sidecar, which mints its own page id. */
  send: () => Promise<unknown>
  closeOnSidecar: (sidecarPageId: string) => Promise<unknown>
}): Promise<unknown> {
  const { host, tabs, worktreeId, original } = input
  const register = (result: unknown, publicPageId: string | undefined) => {
    const created = SidecarBrowserPageResult.parse(result)
    const page = tabs.register(created.browserPageId, publicPageId, worktreeId, {
      ...(typeof original.url === 'string' ? { url: original.url } : {}),
      ...(typeof original.profileId === 'string' ? { profileId: original.profileId } : {})
    })
    return { ...created, browserPageId: page.publicPageId }
  }
  if (!worktreeId || !input.canStream) {
    return register(await input.send(), input.requestedPageId)
  }
  const serveTabs = host.serveBrowserTabs
  let created: Record<string, unknown> & { browserPageId: string }
  if (serveTabs?.canWriteClientPageTab?.(worktreeId)) {
    const pageId = input.requestedPageId ?? randomUUID()
    let started: typeof created | undefined
    await serveTabs.openThenStart(
      sidecarLayoutPage(worktreeId, pageId, original),
      async () => {
        started = register(await input.send(), pageId)
        return { browserPageId: pageId }
      },
      async (closedPageId) => {
        const page = tabs.find(closedPageId)
        if (page) {
          tabs.delete(page)
          host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
          await input.closeOnSidecar(page.sidecarPageId)
        }
      }
    )
    // A concurrent create of the same page started it; its reply carries only the id.
    created = started ?? { browserPageId: pageId }
  } else {
    created = register(await input.send(), input.requestedPageId)
  }
  await publishSidecarCreatedTab(host, worktreeId, created.browserPageId, original, input.rawCaller)
  return created
}

function sidecarLayoutPage(
  worktreeId: string,
  pageId: string,
  original: Record<string, unknown>
): OpenedServeBrowserPage {
  const rawProfileId = optionalString(original.profileId)
  const profileId = rawProfileId === 'default' ? undefined : rawProfileId
  const groupId = optionalString(original.targetGroupId)
  const afterTabId = optionalString(original.afterTabId)
  const browserTabId = optionalString(original.browserTabId)
  return {
    worktreeId,
    pageId,
    url: optionalString(original.url) ?? 'about:blank',
    title: '',
    ...(profileId ? { profileId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(afterTabId ? { afterTabId } : {}),
    ...(browserTabId ? { browserTabId } : {})
  }
}

/** A saved tab whose sidecar page is gone (the sidecar restarted) closes by its saved tab, or no one could close it. */
export function closeSavedTabWithoutSidecarPage(
  host: RuntimeBrowserCommandHost,
  tabs: ElectronSidecarTabRegistry,
  worktreeId: string | undefined,
  pageId: string
): { closed: true } | null {
  if (tabs.find(pageId)) {
    return null
  }
  const owner = worktreeId ?? host.serveBrowserTabs?.savedWorktreeOf(pageId)
  return owner !== undefined && host.retireRuntimeOwnedBrowserSessionTab?.(owner, pageId) === true
    ? { closed: true }
    : null
}
