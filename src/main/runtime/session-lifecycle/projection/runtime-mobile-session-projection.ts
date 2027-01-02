import { readyTerminalPty } from './mobile-terminal-ready-pty'
import { frameAgentStatus } from './frame-agent-status'
import { normalizeCompatibleAgentTitleForOwner } from '#shared/agent-status/title/agent-title-owner'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  RuntimeMobileSessionBrowserTab,
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalTab
} from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  hasValidMobileTerminalTabIdentity,
  mobileTerminalTabPaneKey,
  warnInvalidMobileTerminalTab
} from './mobile-terminal-tab-pane-key'
export { hasValidMobileTerminalTabIdentity, mobileTerminalTabPaneKey }
import {
  locateMobileTerminalProcess,
  readMobileTerminalPaneEvidence,
  type MobileTerminalProcess
} from './mobile-terminal-pane-evidence'
import { settlePublishedPaneStatus } from './mobile-terminal-pane-status'
import { createHookRowsForPaneReader } from './runtime-mobile-hook-rows-reader'
import { resolveMainLayoutStatusPty } from './runtime-mobile-agent-status-projection'
import { finalizeRuntimeMobileSessionTabsResult } from './runtime-mobile-session-result-finalization'
import { withStructuredChatStatus } from './runtime-mobile-structured-tab-status'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'
import { projectRuntimeMobileSessionTitle } from './runtime-mobile-session-title-projection'
import { createRuntimeMobileTerminalSurfaceTitles } from './runtime-mobile-terminal-surface-title'

/** One projection of a snapshot, with the lookups its tabs share. */
type ProjectionPass = {
  snapshot: RuntimeMobileSessionTabsSnapshot
  host: RuntimeMobileSessionProjectionHost
  getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[]
  getLiveBrowserTabs: () => ReturnType<RuntimeMobileSessionProjectionHost['getLiveBrowserTabs']>
  surfaceTitles: ReturnType<typeof createRuntimeMobileTerminalSurfaceTitles>
}

export function projectRuntimeMobileSessionTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  host: RuntimeMobileSessionProjectionHost
): RuntimeMobileSessionTabsResult {
  let liveBrowserTabs: ReturnType<typeof host.getLiveBrowserTabs> | null = null
  const pass: ProjectionPass = {
    snapshot,
    host,
    getHookRowsForPane: createHookRowsForPaneReader(host),
    getLiveBrowserTabs: () => (liveBrowserTabs ??= host.getLiveBrowserTabs(snapshot.worktree)),
    surfaceTitles: createRuntimeMobileTerminalSurfaceTitles(snapshot.tabs)
  }
  // Claim each live PTY once or duplicate leaf keys crash client React.
  const claimedLivePtyIds = new Set<string>()
  const tabs: RuntimeMobileSessionClientTab[] = []
  for (const tab of snapshot.tabs) {
    if (tab.type === 'browser') {
      const browserTab = projectBrowserTab(pass, tab)
      if (browserTab) {
        tabs.push(browserTab)
      }
    } else if (tab.type === 'markdown' || tab.type === 'file') {
      tabs.push(tab)
    } else if (tab.type === 'agent-session') {
      const chat = withStructuredChatStatus(tab, snapshot.worktree, pass.getHookRowsForPane)
      // An absent pin tells a client to keep its own, so an unpin must be spelled out.
      tabs.push(typeof chat.isPinned === 'boolean' ? chat : { ...chat, isPinned: false })
    } else if (!hasValidMobileTerminalTabIdentity(tab)) {
      warnInvalidMobileTerminalTab('session-tabs', snapshot.worktree, tab)
    } else {
      const process = locateMobileTerminalProcess(host, snapshot, tab)
      const livePtyId = process.liveLeafPtyId ?? process.liveSnapshotPty?.ptyId ?? null
      if (livePtyId === null || !claimedLivePtyIds.has(livePtyId)) {
        if (livePtyId !== null) {
          claimedLivePtyIds.add(livePtyId)
        }
        tabs.push(projectTerminalTab(pass, tab, process))
      }
    }
  }
  return finalizeRuntimeMobileSessionTabsResult({ snapshot, tabs }, host)
}

function projectBrowserTab(
  { snapshot, host, getLiveBrowserTabs }: ProjectionPass,
  tab: RuntimeMobileSessionBrowserTab
): RuntimeMobileSessionBrowserTab | null {
  const liveTabs = getLiveBrowserTabs()
  const liveTab = tab.browserPageId ? liveTabs.get(tab.browserPageId) : undefined
  // Renderer snapshots stay authoritative while unmounted; only headless/client rows need a live bridge page.
  if (!liveTab && !host.isRendererOwnedMobileBrowserTab(snapshot, tab)) {
    return null
  }
  // Bridge active means BrowserView/webContents, not Orca tab; the row keeps the renderer's session focus.
  return { ...tab, title: liveTab?.title || tab.title, url: liveTab?.url || tab.url }
}

function projectTerminalTab(
  { snapshot, host, getHookRowsForPane, surfaceTitles }: ProjectionPass,
  snapshotTab: RuntimeMobileSessionTerminalTab,
  process: MobileTerminalProcess
): RuntimeMobileSessionClientTab {
  const paneKey = mobileTerminalTabPaneKey(snapshotTab)
  const replicaStatus = host.getRendererStatus?.(paneKey)
  const tab = replicaStatus ? { ...snapshotTab, agentStatus: replicaStatus.row } : snapshotTab
  const evidence = readMobileTerminalPaneEvidence(
    host,
    tab,
    paneKey,
    process,
    getHookRowsForPane,
    // A split pane never borrows the tab's title; that would repeat the focused pane's name on every pane.
    surfaceTitles.isSplitPane(tab) ? null : host.tabs.get(tab.parentTabId)?.title
  )
  const publishedStatus = settlePublishedPaneStatus(host, tab, evidence, getHookRowsForPane)
  const terminalPty = readyTerminalPty(
    host,
    snapshot.worktree,
    tab,
    paneKey,
    process.liveLeafPtyId,
    process.liveSnapshotPty
  )
  const terminalHandle = terminalPty ? host.issuePtyHandle(terminalPty) : null
  const { agentStatus } =
    publishedStatus ??
    host.buildPtyStatus(
      // Main layout supplies the live pane leaf whose terminal owns status unless an authoritative title clear superseded it.
      resolveMainLayoutStatusPty(evidence.displayLeaf, process.liveLeafPty, process.snapshotPty),
      tab,
      terminalHandle,
      evidence.retained,
      getHookRowsForPane
    )
  const shown = host.withShownQuestion?.(paneKey, agentStatus) ?? agentStatus
  const { projectedTurnCompletedAt, ...framedStatus } = frameAgentStatus(
    shown && host.withLimitSwitch ? host.withLimitSwitch(shown) : shown,
    snapshot.worktree,
    terminalPty,
    () => host.paneResumeRetired?.(paneKey) === true
  )
  const title = surfaceTitles.title(
    tab,
    normalizeCompatibleAgentTitleForOwner(
      evidence.liveTitle,
      evidence.ownerAgent,
      evidence.ownerOptions
    ),
    {
      worktreeId: snapshot.worktree,
      agentStatus: framedStatus.agentStatus,
      agentType: evidence.ownerAgent,
      titleEvidence: evidence.titleEvidence ?? tab.title
    }
  )
  const turnCompletedAt = evidence.hookRow.live?.payload.turnCompletedAt ?? projectedTurnCompletedAt
  // A window themes its rows; without one (a server), the host's own palette does.
  const terminalTheme = tab.terminalTheme ?? host.hostTerminalTheme?.()
  return {
    type: 'terminal',
    id: tab.id,
    parentTabId: tab.parentTabId,
    leafId: tab.leafId,
    title,
    ...(tab.customTitle !== undefined ? { customTitle: tab.customTitle } : {}),
    // A paired desktop re-ranks the title with its own generated name; the session name must reach it.
    ...projectRuntimeMobileSessionTitle(snapshot, tab, host),
    ...(tab.ptyId ? { ptyId: tab.ptyId } : {}),
    // Bind identity to the handle's live owner, never a stale persisted surface.
    ...(terminalPty?.incarnationId ? { incarnationId: terminalPty.incarnationId } : {}),
    ...(terminalTheme ? { terminalTheme } : {}),
    ...(tab.launchAgent ? { launchAgent: tab.launchAgent } : {}),
    ...(terminalPty?.customCliLaunch ? { customCliAgentId: terminalPty.customCliLaunch.id } : {}),
    ...framedStatus,
    ...(Number.isFinite(turnCompletedAt) ? { turnCompletedAt } : {}),
    ...savedTerminalTabFields(tab),
    ...appliedSessionOptionsOf(terminalPty, host),
    isActive: tab.isActive,
    ...(terminalHandle
      ? { status: 'ready' as const, terminal: terminalHandle }
      : { status: 'pending-handle' as const, terminal: null })
  }
}

/** What the tab was saved with; unset fields, an empty draft or folder, and `isPinned: false` stay off the wire. */
function savedTerminalTabFields(tab: RuntimeMobileSessionTerminalTab) {
  return {
    ...(tab.parentLayout ? { parentLayout: tab.parentLayout } : {}),
    ...(tab.startupCwd ? { startupCwd: tab.startupCwd } : {}),
    ...(tab.color != null ? { color: tab.color } : {}),
    ...(tab.isPinned ? { isPinned: true } : {}),
    ...(tab.viewMode ? { viewMode: tab.viewMode } : {}),
    ...(tab.launchDraft ? { launchDraft: tab.launchDraft } : {}),
    ...(tab.launchDraftCreatedAt !== undefined
      ? { launchDraftCreatedAt: tab.launchDraftCreatedAt }
      : {})
  }
}

function appliedSessionOptionsOf(
  pty: RuntimePtyWorktreeRecord | null,
  host: RuntimeMobileSessionProjectionHost
): Pick<RuntimeMobileSessionTerminalTab, 'appliedSessionOptions'> {
  const values = pty ? host.getUntypedLaunchSessionOptions(pty) : undefined
  return values ? { appliedSessionOptions: { ...values } } : {}
}
