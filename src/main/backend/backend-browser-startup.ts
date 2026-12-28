import type { BrowserStartupStateResult } from '#shared/backend/backend-desktop-core-contract'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import { isLocalExecutionHost } from '#shared/execution-host/execution-host'
import { setAgentBrowserUseEnabledResolver } from '../browser/browser-team-policy'
import type { Store } from '../persistence/loading-store/store'
import { setRuntimeBrowserCommandsFactory } from '../runtime/browser/installation/runtime-browser-commands-factory'
import type { BackendServiceCleanup } from './service-composition'

export type DesktopBackendBrowserHostHandle = {
  bindStore(store: Pick<Store, 'getSettings'>): void
}

/**
 * Ensures the desktop backend never runs a headless/server browser provider and enforces
 * the user's Agent Browser Use setting fail-closed until the profile Store is loaded.
 */
export function prepareDesktopBackendBrowserHost(
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): DesktopBackendBrowserHostHandle {
  setRuntimeBrowserCommandsFactory(null)
  setAgentBrowserUseEnabledResolver(() => false)
  registerCleanup(() => setAgentBrowserUseEnabledResolver(null))
  registerCleanup(() => setRuntimeBrowserCommandsFactory(null))
  return {
    bindStore(store) {
      setAgentBrowserUseEnabledResolver(() => store.getSettings().agentBrowserUseEnabled !== false)
    }
  }
}

function isRestoredLocalProfilePage(page: BrowserPage): boolean {
  return (
    !page.docLocation &&
    !page.browserRuntimeEnvironmentId &&
    !page.remoteBrowserPageId &&
    !page.remoteBrowserPageClientHosted &&
    !page.remoteBrowserPagePlacedHere
  )
}

/** Summarizes saved browser tabs and local profile session hints for main's browser hub startup. */
export function collectBackendBrowserStartupState(
  store: Pick<Store, 'getWorkspaceSessionHostIds' | 'getWorkspaceSession'>
): BrowserStartupStateResult {
  let hasSavedBrowserTabs = false
  const seen = new Set<string>()
  const restoredLocalTabSessions: BrowserStartupStateResult['restoredLocalTabSessions'] = []

  for (const hostId of store.getWorkspaceSessionHostIds()) {
    const session = store.getWorkspaceSession(hostId)
    const tabGroups = Object.values(session.browserTabsByWorktree ?? {})
    const pageGroups = Object.values(session.browserPagesByWorkspace ?? {})
    if (
      !hasSavedBrowserTabs &&
      (tabGroups.some((tabs) => tabs.length > 0) || pageGroups.some((pages) => pages.length > 0))
    ) {
      hasSavedBrowserTabs = true
    }
    if (!isLocalExecutionHost(hostId)) {
      continue
    }
    for (const tabs of tabGroups) {
      for (const tab of tabs) {
        if (tab.clientHost) {
          continue
        }
        const pages = session.browserPagesByWorkspace?.[tab.id] ?? []
        const needsLocalBrowserSession =
          pages.length === 0
            ? !tab.docLocation
            : pages.some((page) => isRestoredLocalProfilePage(page))
        if (!needsLocalBrowserSession) {
          continue
        }
        const key = `${tab.sessionPartition ?? ''}\0${tab.sessionProfileId ?? ''}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        restoredLocalTabSessions.push({
          ...(tab.sessionPartition ? { sessionPartition: tab.sessionPartition } : {}),
          ...(tab.sessionProfileId ? { sessionProfileId: tab.sessionProfileId } : {})
        })
      }
    }
  }

  return { hasSavedBrowserTabs, restoredLocalTabSessions }
}
