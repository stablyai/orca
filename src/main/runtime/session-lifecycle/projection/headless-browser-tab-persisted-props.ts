import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeBrowserClientPage } from '../../browser/client-pages/runtime-browser-client-page'
import {
  runtimeBrowserEngineSessionTabs,
  type RuntimeBrowserEngineSessionTabsReader
} from '../../browser/installation/runtime-browser-commands-factory'

const EMPTY_PERSISTED_TAB_PROPS: ReadonlyMap<string, Pick<Tab, 'color' | 'isPinned'>> = new Map()

type ServerBrowserTabSummary = {
  browserPageId: string
  title?: string | null
  url?: string | null
  profileId?: string | null
  loadError?: RuntimeMobileSessionBrowserTab['loadError'] | null
  certificateFailure?: RuntimeMobileSessionBrowserTab['certificateFailure'] | null
  active?: boolean
}

type ServerBrowserTabBridge = {
  getPageNavigationState(
    pageId: string
  ): { loading?: boolean; canGoBack?: boolean; canGoForward?: boolean } | null | undefined
  getRemoteTabFaviconUrl(pageId: string): string | null | undefined
  getPageRowFields(pageId: string): Partial<RuntimeMobileSessionBrowserTab> | null | undefined
}

/** orcad's out-of-process engine pages, listed like bridge pages so client projection keeps their rows. */
export function listEngineBrowserTabs(
  worktreeId: string,
  readEngineTabs: RuntimeBrowserEngineSessionTabsReader = runtimeBrowserEngineSessionTabs
): Omit<BrowserTabInfo, 'index'>[] {
  return readEngineTabs(worktreeId).flatMap((tab) =>
    tab.browserPageId
      ? [
          {
            browserPageId: tab.browserPageId,
            url: tab.url,
            title: tab.title,
            active: tab.isActive,
            worktreeId,
            profileId: tab.browserProfileId ?? null
          }
        ]
      : []
  )
}

/** Combines bridge, out-of-process engine, client-hosted, and unstarted serve browser tabs for one tab list. */
export function buildListedBrowserTabsByPageId(args: {
  worktreeId: string
  includeEngineTabs: boolean
  liveTabs: readonly BrowserTabInfo[]
  clientPages: readonly RuntimeBrowserClientPage[]
  unstartedTabs: readonly BrowserTabInfo[]
  readEngineTabs?: RuntimeBrowserEngineSessionTabsReader
}): Map<string, BrowserTabInfo> {
  const { worktreeId, includeEngineTabs, liveTabs, clientPages, unstartedTabs, readEngineTabs } =
    args
  const byPageId = new Map(liveTabs.map((tab) => [tab.browserPageId, tab]))
  let index = includeEngineTabs ? liveTabs.length : 0
  for (const tab of includeEngineTabs ? listEngineBrowserTabs(worktreeId, readEngineTabs) : []) {
    if (!byPageId.has(tab.browserPageId)) {
      byPageId.set(tab.browserPageId, { ...tab, index: index++ })
    }
  }
  for (const page of clientPages) {
    byPageId.set(page.browserPageId, {
      browserPageId: page.browserPageId,
      index: index++,
      url: page.url,
      title: page.title,
      active: page.active,
      worktreeId,
      profileId: page.browserProfileId
    })
  }
  for (const tab of unstartedTabs) {
    byPageId.set(tab.browserPageId, tab)
  }
  return byPageId
}

export function projectHeadlessEngineBrowserTabs(
  tabs: readonly RuntimeMobileSessionBrowserTab[],
  rendererPageIds: ReadonlySet<string>,
  readSession: () => WorkspaceSessionState | null | undefined,
  worktreeId: string
): RuntimeMobileSessionBrowserTab[] {
  const filtered = tabs.filter(
    (tab) => !tab.browserPageId || !rendererPageIds.has(tab.browserPageId)
  )
  if (filtered.length === 0) {
    return []
  }
  const propsById = indexPersistedBrowserTabProps(
    readSession(),
    worktreeId,
    filtered.flatMap((tab) => (tab.browserPageId ? [{ browserPageId: tab.browserPageId }] : []))
  )
  return filtered.map((tab) => {
    const persisted = tab.browserPageId ? propsById.get(tab.browserPageId) : null
    return persisted ? { ...tab, ...persisted, isPinned: persisted.isPinned === true } : tab
  })
}

export function projectHeadlessServerBrowserTab(
  tab: ServerBrowserTabSummary,
  bridge: ServerBrowserTabBridge | null | undefined,
  persistedProps: Pick<Tab, 'color' | 'isPinned'> | null
): RuntimeMobileSessionBrowserTab {
  const navigation = bridge?.getPageNavigationState(tab.browserPageId)
  return {
    type: 'browser',
    // Offscreen pages lack separate workspace identity; use page id like the server browserWorkspaceId fallback.
    id: tab.browserPageId,
    title: tab.title || tab.url || 'Browser',
    browserWorkspaceId: tab.browserPageId,
    browserPageId: tab.browserPageId,
    browserProfileId: tab.profileId ?? undefined,
    url: tab.url || 'about:blank',
    loading: navigation?.loading ?? false,
    canGoBack: navigation?.canGoBack ?? false,
    canGoForward: navigation?.canGoForward ?? false,
    faviconUrl: bridge?.getRemoteTabFaviconUrl(tab.browserPageId) ?? null,
    loadError: tab.loadError ?? undefined,
    certificateFailure: tab.certificateFailure ?? undefined,
    ...bridge?.getPageRowFields(tab.browserPageId),
    ...(persistedProps && { ...persistedProps, isPinned: persistedProps.isPinned === true }),
    isActive: tab.active === true
  }
}

/** Index persisted browser tab color/pin props once per projection so listing N headless tabs stays O(N). */
export function indexPersistedBrowserTabProps(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  tabs: readonly { browserPageId: string }[]
): ReadonlyMap<string, Pick<Tab, 'color' | 'isPinned'>> {
  if (tabs.length === 0 || !session) {
    return EMPTY_PERSISTED_TAB_PROPS
  }
  const unifiedTabs = session.unifiedTabs?.[worktreeId]
  if (!unifiedTabs || unifiedTabs.length === 0) {
    return EMPTY_PERSISTED_TAB_PROPS
  }
  const result = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  const propsById = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  const propsByBrowserTabId = new Map<string, Pick<Tab, 'color' | 'isPinned'>>()
  for (const candidate of unifiedTabs) {
    const props = { color: candidate.color, isPinned: candidate.isPinned }
    if (!propsById.has(candidate.id)) {
      propsById.set(candidate.id, props)
    }
    if (!propsById.has(candidate.entityId)) {
      propsById.set(candidate.entityId, props)
    }
    if (candidate.contentType === 'browser' && !propsByBrowserTabId.has(candidate.entityId)) {
      propsByBrowserTabId.set(candidate.entityId, props)
    }
  }
  for (const savedTab of session.browserTabsByWorktree?.[worktreeId] ?? []) {
    const props = propsByBrowserTabId.get(savedTab.id) ?? propsById.get(savedTab.id)
    if (!props) {
      continue
    }
    for (const page of session.browserPagesByWorkspace?.[savedTab.id] ?? []) {
      if (!result.has(page.id)) {
        result.set(page.id, props)
      }
    }
  }
  for (const { browserPageId: pageId } of tabs) {
    if (!result.has(pageId)) {
      const direct = propsById.get(pageId)
      if (direct) {
        result.set(pageId, direct)
      }
    }
  }
  return result
}
