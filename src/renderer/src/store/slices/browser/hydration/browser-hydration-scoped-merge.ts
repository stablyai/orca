import type { AppState } from '../../../types'
import type { projectHydratedBrowserSession } from './browser-hydration-state'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'

// The saved session skips hosted tabs and another desktop's. Keep the ones already drawn.
export function liveHostedBrowserTabIds(
  state: AppState,
  keys: Iterable<string> | null
): Set<string> {
  const ids = new Set<string>()
  for (const key of keys ?? []) {
    const environmentId = runtimeEnvironmentIdUnlessTwin(state, key)
    if (!environmentId) {
      continue
    }
    const isServerDrawn = isRemoteClientLayoutWorkspace(environmentId, key)
    for (const tab of state.browserTabsByWorktree[key] ?? []) {
      if (
        tab.isPairedDesktopPage ||
        (isServerDrawn && tab.clientHost && !tab.clientHost.desktopOnly)
      ) {
        ids.add(tab.id)
      }
    }
  }
  return ids
}

function replaceKeysInRecord<V>(
  current: Record<string, V>,
  next: Record<string, V>,
  replaceKeys: ReadonlySet<string>
): Record<string, V> {
  return {
    ...Object.fromEntries(Object.entries(current).filter(([key]) => !replaceKeys.has(key))),
    ...Object.fromEntries(Object.entries(next).filter(([key]) => replaceKeys.has(key)))
  }
}

type ProjectedBrowserSession = ReturnType<typeof projectHydratedBrowserSession>

/** Merge hydrated browser state strictly for `replaceKeys`, preserving every other workspace untouched. */
export function mergeScopedBrowserHydration(
  current: Pick<
    AppState,
    | 'activeWorktreeId'
    | 'browserTabsByWorktree'
    | 'browserPagesByWorkspace'
    | 'activeBrowserTabIdByWorktree'
    | 'activeBrowserTabId'
    | 'activeTabTypeByWorktree'
    | 'activeTabType'
    | 'browserAnnotationsByPageId'
    | 'remoteBrowserPageHandlesByPageId'
    | 'browserCertificateFailuresByPageId'
    | 'browserAnnotationMarkerIdsByPageId'
    | 'browserUrlHistory'
    | 'workspaceDocHistory'
    | 'clientHostedBrowserCloseIntentsByEnvironment'
  >,
  restored: ProjectedBrowserSession,
  replaceKeys: ReadonlySet<string>,
  liveHostedTabIds: ReadonlySet<string>
): ProjectedBrowserSession {
  const replacedBrowserIds = new Set<string>()
  const restoredBrowserIds = new Set<string>()
  const replacedPageIds = new Set<string>()
  const restoredPageIds = new Set<string>()
  for (const wsKey of replaceKeys) {
    for (const tab of current.browserTabsByWorktree[wsKey] ?? []) {
      if (liveHostedTabIds.has(tab.id)) {
        continue
      }
      replacedBrowserIds.add(tab.id)
      for (const page of current.browserPagesByWorkspace[tab.id] ?? []) {
        replacedPageIds.add(page.id)
      }
    }
    for (const tab of restored.browserTabsByWorktree[wsKey] ?? []) {
      if (liveHostedTabIds.has(tab.id)) {
        continue
      }
      restoredBrowserIds.add(tab.id)
      for (const page of restored.browserPagesByWorkspace[tab.id] ?? []) {
        restoredPageIds.add(page.id)
      }
    }
  }

  const browserTabsByWorktree = replaceKeysInRecord(
    current.browserTabsByWorktree,
    restored.browserTabsByWorktree,
    replaceKeys
  )
  const browserPagesByWorkspace = {
    ...Object.fromEntries(
      Object.entries(current.browserPagesByWorkspace).filter(
        ([bwId]) => !replacedBrowserIds.has(bwId)
      )
    ),
    ...Object.fromEntries(
      Object.entries(restored.browserPagesByWorkspace).filter(([bwId]) =>
        restoredBrowserIds.has(bwId)
      )
    )
  }
  const activeBrowserTabIdByWorktree = replaceKeysInRecord(
    current.activeBrowserTabIdByWorktree,
    restored.activeBrowserTabIdByWorktree,
    replaceKeys
  )
  const activeTabTypeByWorktree = replaceKeysInRecord(
    current.activeTabTypeByWorktree,
    restored.activeTabTypeByWorktree,
    replaceKeys
  )
  for (const key of replaceKeys) {
    const hosted = current.browserTabsByWorktree[key]?.filter((tab) => liveHostedTabIds.has(tab.id))
    if (!hosted?.length) {
      continue
    }
    const other = (browserTabsByWorktree[key] ?? []).filter((tab) => !liveHostedTabIds.has(tab.id))
    browserTabsByWorktree[key] = [...hosted, ...other]
    const active = current.activeBrowserTabIdByWorktree[key]
    if (active && liveHostedTabIds.has(active)) {
      activeBrowserTabIdByWorktree[key] = active
      activeTabTypeByWorktree[key] = current.activeTabTypeByWorktree[key]
    }
  }
  const browserAnnotationsByPageId = {
    ...Object.fromEntries(
      Object.entries(current.browserAnnotationsByPageId).filter(
        ([pageId]) => !replacedPageIds.has(pageId)
      )
    ),
    ...Object.fromEntries(
      Object.entries(restored.browserAnnotationsByPageId).filter(([pageId]) =>
        restoredPageIds.has(pageId)
      )
    )
  }
  const hasRemovedHandles = Object.keys(current.remoteBrowserPageHandlesByPageId).some((pageId) =>
    replacedPageIds.has(pageId)
  )
  const restoredHandleEntries = Object.entries(restored.remoteBrowserPageHandlesByPageId).filter(
    ([pageId]) => restoredPageIds.has(pageId)
  )
  const remoteBrowserPageHandlesByPageId =
    hasRemovedHandles || restoredHandleEntries.length > 0
      ? {
          ...Object.fromEntries(
            Object.entries(current.remoteBrowserPageHandlesByPageId).filter(
              ([pageId]) => !replacedPageIds.has(pageId)
            )
          ),
          ...Object.fromEntries(restoredHandleEntries)
        }
      : current.remoteBrowserPageHandlesByPageId
  const activeInScope =
    current.activeWorktreeId !== null &&
    replaceKeys.has(current.activeWorktreeId) &&
    !liveHostedTabIds.has(current.activeBrowserTabId ?? '')
  const activeBrowserTabId = activeInScope
    ? restored.activeBrowserTabId
    : current.activeBrowserTabId
  const activeTabType = activeInScope ? restored.activeTabType : current.activeTabType
  const browserCertificateFailuresByPageId = current.browserCertificateFailuresByPageId
  const browserAnnotationMarkerIdsByPageId = current.browserAnnotationMarkerIdsByPageId
  const browserUrlHistory = current.browserUrlHistory
  const workspaceDocHistory = current.workspaceDocHistory
  const clientHostedBrowserCloseIntentsByEnvironment = {
    ...current.clientHostedBrowserCloseIntentsByEnvironment,
    ...restored.clientHostedBrowserCloseIntentsByEnvironment
  }
  return {
    browserTabsByWorktree,
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree,
    activeBrowserTabId,
    activeTabTypeByWorktree,
    activeTabType,
    remoteBrowserPageHandlesByPageId,
    browserCertificateFailuresByPageId,
    browserAnnotationsByPageId,
    browserAnnotationMarkerIdsByPageId,
    browserUrlHistory,
    workspaceDocHistory,
    clientHostedBrowserCloseIntentsByEnvironment
  }
}
