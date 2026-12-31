/// <reference types="chrome" />
import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  type BrowserExtensionCaller,
  type BrowserExtensionMethod
} from '../api-runtime/browser-extension-namespace-registry'
import {
  createBrowserExtensionTabResolver,
  describeBrowserExtensionTab,
  listBrowserExtensionTabs,
  requireCallerTab,
  resolveCallerWindowId,
  type BrowserExtensionTabEntry
} from '../tabs-and-windows/browser-extension-tab-model'
import {
  describeBrowserExtensionDiscardedTab,
  findBrowserExtensionDiscardedTab,
  listBrowserExtensionDiscardedTabs,
  type BrowserExtensionDiscardedTabEntry
} from '../tabs-and-windows/browser-extension-discarded-tab-model'
import { FIRST_DISCARDED_BROWSER_TAB_ID } from '../tabs-and-windows/browser-extension-discarded-tabs'

const tabIdSchema = lazyZodSchema(() => z.number().int().nonnegative())
const optionalTabId = lazyZodSchema(() =>
  z.tuple([unwrapLazyZodSchema(tabIdSchema).nullable().optional()])
)
const moveSchema = lazyZodSchema(() =>
  z
    .object({ index: z.number().int(), windowId: z.number().int() })
    .partial({ windowId: true })
    .loose()
)
const moveArgsSchema = lazyZodSchema(() => {
  const tabId = unwrapLazyZodSchema(tabIdSchema)
  return z.tuple([z.union([tabId, z.array(tabId)]), unwrapLazyZodSchema(moveSchema)])
})

// Why its own world: the page's main world must never see (or tamper with) Orca's reads.
const DETECT_LANGUAGE_WORLD_ID = 1_998
const READ_LANG_SCRIPT = "document.documentElement ? document.documentElement.lang : ''"

/** Chrome's default tab: the active one in the caller's current window. */
function requireTabOrActive(
  caller: BrowserExtensionCaller,
  tabId: number | null | undefined
): BrowserExtensionTabEntry {
  if (tabId != null) {
    return requireCallerTab(caller, tabId)
  }
  const windowId = resolveCallerWindowId(caller)
  const active = listBrowserExtensionTabs(caller.session).find(
    (entry) => entry.active && entry.windowId === windowId
  )
  if (!active) {
    throw new BrowserExtensionApiError('No active tab')
  }
  return active
}

function goInHistory(
  caller: BrowserExtensionCaller,
  tabId: number | null | undefined,
  back: boolean
) {
  const history = requireTabOrActive(caller, tabId).contents.navigationHistory
  if (back ? !history.canGoBack() : !history.canGoForward()) {
    throw new BrowserExtensionApiError('Cannot find a next page in history.')
  }
  if (back) {
    history.goBack()
  } else {
    history.goForward()
  }
}

/** Resolve the whole batch before any closes, sharing indexes only for this synchronous read. */
export function requireCallerTabs(
  caller: BrowserExtensionCaller,
  tabIds: number | readonly number[]
) {
  const ids = typeof tabIds === 'number' ? [tabIds] : tabIds
  if (ids.length === 1) {
    const [id] = ids
    return [findBrowserExtensionDiscardedTab(caller.session, id) ?? requireCallerTab(caller, id)]
  }
  const resolve = createBrowserExtensionTabResolver()
  let discarded: Map<number, BrowserExtensionDiscardedTabEntry> | undefined
  return ids.map((id) => {
    if (id >= FIRST_DISCARDED_BROWSER_TAB_ID) {
      if (!discarded) {
        discarded = new Map()
        for (const entry of listBrowserExtensionDiscardedTabs(caller.session)) {
          discarded.set(entry.tab.tabId, entry)
        }
      }
      const tab = discarded.get(id)
      if (tab) {
        return tab
      }
    }
    return requireCallerTab(caller, id, resolve)
  })
}

/** A BCP 47 tag's language, as Chrome's detector names it; 'und' when the page names none. */
function languageFromLangAttribute(lang: unknown): string {
  const primary = typeof lang === 'string' ? lang.trim().split(/[-_]/)[0].toLowerCase() : ''
  return /^[a-z]{2,3}$/.test(primary) ? primary : 'und'
}

/**
 * Small tabs methods Orca answers without a Chrome equivalent underneath: tab order, discarding
 * and language detection are approximations (see each), history navigation is real.
 */
export const tabsPageMethods: Record<string, BrowserExtensionMethod> = {
  goBack: defineBrowserExtensionMethod(optionalTabId, (caller, tabId) =>
    goInHistory(caller, tabId, true)
  ),
  goForward: defineBrowserExtensionMethod(optionalTabId, (caller, tabId) =>
    goInHistory(caller, tabId, false)
  ),
  // Why unchanged: Orca's tab order lives in the renderer's workspace model, which main cannot reorder.
  move: defineBrowserExtensionMethod(moveArgsSchema, (caller, tabIds) => {
    const tabs = requireCallerTabs(caller, tabIds).map((entry) =>
      'tab' in entry
        ? describeBrowserExtensionDiscardedTab(caller.extension, entry)
        : describeBrowserExtensionTab(caller.extension, entry)
    )
    return tabs.length === 1 ? tabs[0] : tabs
  }),
  // Why a loaded tab stays loaded: Orca cannot unload a shown page; an unloaded one already is.
  discard: defineBrowserExtensionMethod(optionalTabId, (caller, tabId) => {
    const discarded = tabId == null ? null : findBrowserExtensionDiscardedTab(caller.session, tabId)
    return discarded
      ? describeBrowserExtensionDiscardedTab(caller.extension, discarded)
      : describeBrowserExtensionTab(caller.extension, requireTabOrActive(caller, tabId))
  }),
  // Why the page's lang attribute: Chrome runs a text classifier Orca does not have.
  detectLanguage: defineBrowserExtensionMethod(optionalTabId, async (caller, tabId) => {
    const { contents } = requireTabOrActive(caller, tabId)
    const lang: unknown = await contents
      .executeJavaScriptInIsolatedWorld(DETECT_LANGUAGE_WORLD_ID, [{ code: READ_LANG_SCRIPT }])
      .catch(() => '')
    return languageFromLangAttribute(lang)
  })
}
