/// <reference types="chrome" />
import { isBlankBrowserUrl } from '#shared/browser/browser-blank-page'
import { requireOpenableUrl } from '../tabs-and-windows/browser-extension-requested-navigation'

import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  activateBrowserExtensionTab,
  closeBrowserExtensionTab,
  createBrowserExtensionTabResolver,
  describeBrowserExtensionTab,
  listBrowserExtensionTabs,
  mergeNativeTab,
  requireCallerTab,
  resolveBrowserExtensionTab,
  resolveCallerWindowId,
  type BrowserExtensionTabEntry
} from '../tabs-and-windows/browser-extension-tab-model'
import { openBrowserExtensionTab } from '../tabs-and-windows/browser-extension-tab-open'
import {
  matchesDiscardedTabNativeQuery,
  matchesOrcaTabQuery,
  parseTabQueryUrlPatterns,
  type OrcaTabQuery
} from '../tabs-and-windows/browser-extension-tab-query'
import {
  activateBrowserExtensionDiscardedTab,
  closeBrowserExtensionDiscardedTab,
  describeBrowserExtensionDiscardedTab,
  findBrowserExtensionDiscardedTab,
  listBrowserExtensionDiscardedTabs,
  type BrowserExtensionDiscardedTabEntry
} from '../tabs-and-windows/browser-extension-discarded-tab-model'
import {
  findBrowserExtensionCallerAgentPage,
  placeBrowserExtensionCallerTab
} from '../tabs-and-windows/browser-extension-agent-caller'
import { canExtensionSeeTabUrl } from '../permissions/browser-extension-tab-url-access'
import { captureVisibleTabMethod } from './tabs-capture'
import { requireCallerTabs, tabsPageMethods } from './tabs-page-methods'
import {
  getLastFocusedBrowserExtensionWindowId,
  listBrowserExtensionWindows
} from '../tabs-and-windows/browser-extension-window-model'

const tabIdSchema = lazyZodSchema(() => z.number().int().nonnegative())
const nativeTabSchema = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const queryInfoSchema = lazyZodSchema(() =>
  z
    .object({
      // Chrome reads null as an absent filter.
      url: z
        .union([z.string(), z.array(z.string())])
        .nullish()
        .transform((value) => value ?? undefined),
      title: z
        .string()
        .nullish()
        .transform((value) => value ?? undefined),
      active: z.boolean(),
      highlighted: z.boolean(),
      currentWindow: z.boolean(),
      lastFocusedWindow: z.boolean(),
      windowId: z.number().int(),
      windowType: z.string(),
      status: z.string(),
      index: z.number().int(),
      pinned: z.boolean(),
      discarded: z.boolean(),
      frozen: z.boolean(),
      groupId: z.number().int()
    })
    .partial()
    .loose()
)
const createPropertiesSchema = lazyZodSchema(() =>
  z
    .object({
      url: z.string(),
      active: z.boolean(),
      selected: z.boolean(),
      windowId: z.number().int(),
      index: z.number().int(),
      pinned: z.boolean(),
      openerTabId: tabIdSchema
    })
    .partial()
    .loose()
)
const updatePropertiesSchema = lazyZodSchema(() =>
  z
    .object({
      url: z.string(),
      muted: z.boolean(),
      active: z.boolean(),
      selected: z.boolean(),
      highlighted: z.boolean()
    })
    .partial()
    .loose()
)

async function createTab(
  caller: BrowserExtensionCaller,
  url: string,
  active: boolean,
  sourceTabId?: number
): Promise<chrome.tabs.Tab> {
  const tabId = await openBrowserExtensionTab(
    caller.browserProfileId,
    url,
    placeBrowserExtensionCallerTab(caller, active, sourceTabId)
  )
  return describeBrowserExtensionTab(caller.extension, requireCallerTab(caller, tabId))
}

/** Electron's own result hides url/title without "tabs"; an activeTab grant still shows them. */
function mergeCallerTab(
  caller: BrowserExtensionCaller,
  nativeTab: Record<string, unknown>,
  entry: BrowserExtensionTabEntry
): chrome.tabs.Tab {
  const tab = mergeNativeTab(nativeTab, entry)
  // Extensions run with allowFileAccess: false; strip native file:// metadata even with "tabs".
  const realUrl = entry.contents.getURL()
  if (/^file:/i.test(realUrl) || (tab.url !== undefined && /^file:/i.test(tab.url))) {
    const { url: _u, title: _t, favIconUrl: _f, ...rest } = tab
    return rest
  }
  if (tab.url !== undefined) {
    return tab
  }
  const described = describeBrowserExtensionTab(caller.extension, entry)
  return described.url === undefined ? tab : { ...tab, url: described.url, title: described.title }
}

function queryTabs(
  caller: BrowserExtensionCaller,
  query: OrcaTabQuery & Record<string, unknown>,
  nativeTabs: Record<string, unknown>[]
): chrome.tabs.Tab[] {
  const parsedUrls = parseTabQueryUrlPatterns(query.url)
  if (!parsedUrls.ok) {
    throw new BrowserExtensionApiError(`Invalid url pattern '${parsedUrls.pattern}'`)
  }
  const context = {
    callerWindowId: resolveCallerWindowId(caller),
    lastFocusedWindowId: getLastFocusedBrowserExtensionWindowId(caller.session),
    windowTypeById: new Map(
      listBrowserExtensionWindows(caller.session).map((entry) => [entry.window.id, entry.type])
    ),
    urlMatchers: parsedUrls.matchers
  }
  // Electron's query never sees discarded tabs, so its audio/mute/autoDiscardable keys apply here.
  const discarded = matchesDiscardedTabNativeQuery(query)
    ? listBrowserExtensionDiscardedTabs(caller.session).map((entry) =>
        describeBrowserExtensionDiscardedTab(caller.extension, entry)
      )
    : []
  const resolveTab = createBrowserExtensionTabResolver()
  return nativeTabs
    .flatMap((nativeTab) => {
      const entry = typeof nativeTab.id === 'number' ? resolveTab(nativeTab.id) : null
      return entry && entry.contents.session === caller.session
        ? [mergeCallerTab(caller, nativeTab, entry)]
        : []
    })
    .concat(discarded)
    .filter((tab) => matchesOrcaTabQuery(tab, query, context))
    .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
}

/** Highlighting is activating in a one-tab selection (Chrome); an agent's call never switches tabs. */
function mayActivateTab(
  caller: BrowserExtensionCaller,
  properties: z.infer<typeof updatePropertiesSchema>
): boolean {
  return (
    Boolean((properties.active ?? properties.selected) || properties.highlighted) &&
    !findBrowserExtensionCallerAgentPage(caller)
  )
}

/** Activation shows the page, which loads it (onReplaced follows); a URL needs a loaded page. */
async function updateDiscardedTab(
  caller: BrowserExtensionCaller,
  entry: BrowserExtensionDiscardedTabEntry,
  properties: z.infer<typeof updatePropertiesSchema>
): Promise<chrome.tabs.Tab> {
  if (properties.url !== undefined) {
    throw new BrowserExtensionApiError(`Cannot navigate tab ${entry.tab.tabId} until it loads`)
  }
  if (mayActivateTab(caller, properties)) {
    await activateBrowserExtensionDiscardedTab(entry)
  }
  const current = findBrowserExtensionDiscardedTab(caller.session, entry.tab.tabId)
  return describeBrowserExtensionDiscardedTab(caller.extension, current ?? entry)
}

export function registerTabsNamespace(): void {
  registerBrowserExtensionNamespace('tabs', {
    methods: {
      // Why the native result rides along: Electron provides native tab metadata and audio/mute filtering.
      query: defineBrowserExtensionMethod(
        z.tuple([queryInfoSchema.optional(), z.array(nativeTabSchema)]),
        (caller, queryInfo, nativeTabs) => queryTabs(caller, queryInfo ?? {}, nativeTabs)
      ),
      // Why a null native result: Electron's get fails for a discarded tab, which only Orca knows.
      get: defineBrowserExtensionMethod(
        z.tuple([tabIdSchema, nativeTabSchema.nullable()]),
        (caller, tabId, nativeTab) => {
          const discarded = findBrowserExtensionDiscardedTab(caller.session, tabId)
          return discarded
            ? describeBrowserExtensionDiscardedTab(caller.extension, discarded)
            : mergeCallerTab(caller, nativeTab ?? {}, requireCallerTab(caller, tabId))
        }
      ),
      getCurrent: defineBrowserExtensionMethod(z.tuple([]), (caller) => {
        const entry = caller.webContents ? resolveBrowserExtensionTab(caller.webContents.id) : null
        return entry ? describeBrowserExtensionTab(caller.extension, entry) : undefined
      }),
      create: defineBrowserExtensionMethod(
        z.tuple([createPropertiesSchema.optional()]),
        (caller, properties) =>
          createTab(
            caller,
            requireOpenableUrl(caller, properties?.url, caller.session),
            (properties?.active ?? properties?.selected) !== false,
            properties?.openerTabId
          )
      ),
      duplicate: defineBrowserExtensionMethod(z.tuple([tabIdSchema]), (caller, tabId) => {
        const discarded = findBrowserExtensionDiscardedTab(caller.session, tabId)
        const url = discarded?.tab.url ?? requireCallerTab(caller, tabId).contents.getURL()
        const target = requireOpenableUrl(
          caller,
          isBlankBrowserUrl(url) ? undefined : url,
          caller.session,
          canExtensionSeeTabUrl(caller.extension, caller.session, url, tabId) ? url : ''
        )
        return createTab(caller, target, true, tabId)
      }),
      remove: defineBrowserExtensionMethod(
        z.tuple([z.union([tabIdSchema, z.array(tabIdSchema)])]),
        async (caller, tabIds) => {
          const entries = requireCallerTabs(caller, tabIds)
          for (const entry of entries) {
            await ('tab' in entry
              ? closeBrowserExtensionDiscardedTab(entry)
              : closeBrowserExtensionTab(entry))
          }
        }
      ),
      // Why main-side: Electron's native update navigates without Orca's URL rules.
      update: defineBrowserExtensionMethod(
        z.union([
          z.tuple([updatePropertiesSchema]),
          z.tuple([tabIdSchema.nullable().optional(), updatePropertiesSchema])
        ]),
        async (caller, ...args) => {
          const [tabId, properties] = args.length === 1 ? [null, args[0]] : args
          // Chrome: the active tab of the caller's current window.
          const windowId = resolveCallerWindowId(caller)
          const isCurrent = (entry: { active: boolean; windowId: number }): boolean =>
            entry.active && entry.windowId === windowId
          const fallbackId =
            listBrowserExtensionTabs(caller.session).find(isCurrent)?.contents.id ??
            listBrowserExtensionDiscardedTabs(caller.session).find(isCurrent)?.tab.tabId
          const id = tabId ?? fallbackId
          if (id === undefined) {
            throw new BrowserExtensionApiError('No active tab')
          }
          const discarded = findBrowserExtensionDiscardedTab(caller.session, id)
          if (discarded) {
            return updateDiscardedTab(caller, discarded, properties)
          }
          const entry = requireCallerTab(caller, id)
          if (properties.url !== undefined) {
            const url = requireOpenableUrl(caller, properties.url, entry.contents.session)
            entry.contents.loadURL(url).catch(() => {})
          }
          if (properties.muted !== undefined) {
            entry.contents.setAudioMuted(properties.muted)
          }
          if (mayActivateTab(caller, properties)) {
            await activateBrowserExtensionTab(entry)
          }
          return describeBrowserExtensionTab(caller.extension, requireCallerTab(caller, id))
        }
      ),
      captureVisibleTab: captureVisibleTabMethod,
      ...tabsPageMethods
    },
    events: ['onActivated', 'onCreated', 'onUpdated', 'onRemoved', 'onReplaced']
  })
}
