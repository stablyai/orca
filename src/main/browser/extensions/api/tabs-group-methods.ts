import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  TAB_GROUP_ID_NONE,
  createBrowserExtensionTabGroup,
  findBrowserExtensionTabGroup,
  setBrowserExtensionTabGroup
} from '../tabs-and-windows/browser-extension-tab-groups'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import { emitBrowserExtensionTabUpdated } from '../tabs-and-windows/browser-extension-tab-lifecycle'
import { FIRST_DISCARDED_BROWSER_TAB_ID } from '../tabs-and-windows/browser-extension-discarded-tabs'
import {
  describeBrowserExtensionDiscardedTab,
  listBrowserExtensionDiscardedTabs,
  type BrowserExtensionDiscardedTabEntry
} from '../tabs-and-windows/browser-extension-discarded-tab-model'
import {
  requireCallerTab,
  requireCallerWindow
} from '../tabs-and-windows/browser-extension-tab-model'
import { WINDOW_ID_CURRENT } from '../tabs-and-windows/browser-extension-window-model'

const tabIdsSchema = lazyZodSchema(() =>
  z.union([z.number().int(), z.array(z.number().int()).min(1)])
)

type ResolvedGroupTab = {
  tabId: number
  windowId: number
  contents: Electron.WebContents | null
  discarded: BrowserExtensionDiscardedTabEntry | null
}

/** Resolves a batch of loaded or discarded tabs in the caller's session with at most one discarded scan. */
function resolveTabs(
  caller: BrowserExtensionCaller,
  rawTabIds: number | number[]
): ResolvedGroupTab[] {
  let discardedById: Map<number, BrowserExtensionDiscardedTabEntry> | null = null
  return [rawTabIds].flat().map((tabId) => {
    if (tabId >= FIRST_DISCARDED_BROWSER_TAB_ID) {
      discardedById ??= new Map(
        listBrowserExtensionDiscardedTabs(caller.session).map((entry) => [entry.tab.tabId, entry])
      )
      const discarded = discardedById.get(tabId)
      if (discarded) {
        return { tabId, windowId: discarded.windowId, contents: null, discarded }
      }
    }
    const { windowId, contents } = requireCallerTab(caller, tabId)
    return { tabId, windowId, contents, discarded: null }
  })
}

function emitDiscardedTabGrouped(
  sess: Electron.Session,
  entry: BrowserExtensionDiscardedTabEntry,
  groupId: number
): void {
  emitBrowserExtensionEvent({ session: sess }, 'tabs', 'onUpdated', (extension) => [
    entry.tab.tabId,
    { groupId },
    describeBrowserExtensionDiscardedTab(extension, entry)
  ])
}

function regroup(caller: BrowserExtensionCaller, tabs: ResolvedGroupTab[], groupId: number): void {
  for (const { tabId, contents, discarded } of tabs) {
    if (!setBrowserExtensionTabGroup(caller.session, tabId, groupId)) {
      continue
    }
    if (contents) {
      emitBrowserExtensionTabUpdated(contents, { groupId })
    } else if (discarded) {
      emitDiscardedTabGrouped(caller.session, discarded, groupId)
    }
  }
}

const groupOptionsSchema = lazyZodSchema(() =>
  z.tuple([
    z
      .object({
        tabIds: tabIdsSchema,
        groupId: z.number().int().optional(),
        createProperties: z.object({ windowId: z.number().int().optional() }).optional()
      })
      .strict()
  ])
)
const ungroupSchema = lazyZodSchema(() => z.tuple([tabIdsSchema]))

export const tabsGroupMethods = {
  group: defineBrowserExtensionMethod(groupOptionsSchema, (caller, options) => {
    // Every id and the window are checked before any tab moves.
    const tabs = resolveTabs(caller, options.tabIds)
    if (options.groupId !== undefined && options.createProperties) {
      throw new BrowserExtensionApiError('Cannot specify both groupId and createProperties.')
    }
    const group =
      options.groupId === undefined
        ? null
        : findBrowserExtensionTabGroup(caller.session, options.groupId)
    if (options.groupId !== undefined && !group) {
      throw new BrowserExtensionApiError(`No group with id: ${options.groupId}.`)
    }
    const windowId =
      group?.windowId ??
      requireCallerWindow(caller, options.createProperties?.windowId ?? WINDOW_ID_CURRENT).window.id
    if (tabs.some((tab) => tab.windowId !== windowId)) {
      throw new BrowserExtensionApiError('Orca cannot move a tab to another window to group it')
    }
    const groupId = group?.id ?? createBrowserExtensionTabGroup(caller.session, windowId).id
    regroup(caller, tabs, groupId)
    return groupId
  }),
  ungroup: defineBrowserExtensionMethod(ungroupSchema, (caller, tabIds) => {
    const tabs = resolveTabs(caller, tabIds)
    regroup(caller, tabs, TAB_GROUP_ID_NONE)
  })
}
