import type { prepareWebSessionTabsSnapshotBrowser } from './apply-preparation-browser'
import { isAgentSessionTab } from '../tab-projection/terminal-surfaces'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'

type BrowserPreparation = ReturnType<typeof prepareWebSessionTabsSnapshotBrowser>

/** The tab the host names as active; an older host marks it on the tab instead. */
function findHostActiveTab<T extends { id: string; isActive?: boolean }>(
  tabs: readonly T[],
  activeTabId: string | null | undefined
): T | null {
  return tabs.find((tab) => tab.id === activeTabId) ?? tabs.find((tab) => tab.isActive) ?? null
}

/** The host's active tab of each kind, and its local mirror. */
export function resolveHostActiveTabs({
  snapshot,
  terminalSurfaceTabs,
  readyBrowserTabs,
  readyEditorTabs,
  mirroredBrowserTabs,
  mirroredEditorTabs,
  mirroredAgentTabs
}: BrowserPreparation) {
  const activeHostTerminalId =
    findHostActiveTab(terminalSurfaceTabs, snapshot.activeTabId)?.id ?? null
  const activeHostTerminalParentId = findHostActiveTab(
    terminalSurfaceTabs,
    activeHostTerminalId
  )?.parentTabId
  const activeHostBrowser = findHostActiveTab(readyBrowserTabs, snapshot.activeTabId)
  const activeMirroredBrowser = activeHostBrowser
    ? (mirroredBrowserTabs.find(
        (entry) => entry.remotePageId === activeHostBrowser.browserPageId
      ) ?? null)
    : null
  const activeHostEditor = findHostActiveTab(readyEditorTabs, snapshot.activeTabId)
  const activeMirroredEditor = activeHostEditor
    ? (mirroredEditorTabs.find((entry) => entry.hostTabId === activeHostEditor.id) ?? null)
    : null
  const activeHostAgent =
    snapshot.tabs
      .filter(isAgentSessionTab)
      .find((tab) => tab.id === snapshot.activeTabId || tab.isActive) ?? null
  const activeMirroredAgent = activeHostAgent
    ? mirroredAgentTabs.find((entry) => entry.hostTabId === activeHostAgent.id)
    : null

  return {
    activeHostTerminalId,
    activeMirroredTerminalId: activeHostTerminalId
      ? toWebTerminalSurfaceTabId(activeHostTerminalParentId ?? activeHostTerminalId)
      : null,
    activeHostBrowser,
    activeMirroredBrowser,
    activeMirroredBrowserTabId: activeMirroredBrowser?.unifiedTab.id ?? null,
    activeMirroredBrowserWorkspaceId: activeMirroredBrowser?.workspace.id ?? null,
    activeHostEditor,
    activeMirroredEditor,
    activeMirroredEditorFileId: activeMirroredEditor?.file.id ?? null,
    activeMirroredEditorTabId: activeMirroredEditor?.unifiedTab.id ?? null,
    activeHostAgent,
    activeMirroredAgentTabId: activeMirroredAgent?.unifiedTab.id ?? null
  }
}
