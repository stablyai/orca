import { resolvePaneAgentOwnerRecord } from '#shared/agent-status/identity/pane-agent-owner'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeAgentRowSnapshot } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import {
  getLatestAgentCandidateTitle,
  getLatestPtyTitle,
  getLeafDisplayRecord,
  getPtyDisplayRecord
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { findSnapshotPty, isPtyLive } from './mobile-terminal-ready-pty'
import {
  selectRuntimeHookAgentRowForPane,
  type RuntimeHookAgentRowLookup
} from './runtime-mobile-agent-status-projection'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'

/** The process behind a terminal row: the pane's own live PTY, else the one its snapshot names. */
export type MobileTerminalProcess = {
  leaf: RuntimeLeafRecord | null
  liveLeafPtyId: string | null
  liveLeafPty: RuntimePtyWorktreeRecord | null
  /** Looked up only without a live pane PTY; it may have exited. */
  snapshotPty: RuntimePtyWorktreeRecord | null
  liveSnapshotPty: RuntimePtyWorktreeRecord | null
}

export type MobileTerminalPaneEvidence = {
  retained: RuntimeAgentRowSnapshot | null
  hookRow: RuntimeHookAgentRowLookup
  /** The leaf as displayed, with any authoritative title clear applied. */
  displayLeaf: RuntimeLeafRecord | null
  /** The displayed record of the PTY whose title may correct a published status. */
  statusPty: RuntimePtyWorktreeRecord | null
  /** The newest title the pane itself reported. */
  titleEvidence: string | null
  liveTitle: string
  ownerAgent: AgentType | null
  ownerOptions: { ownerIsLaunch: boolean }
}

export function locateMobileTerminalProcess(
  host: RuntimeMobileSessionProjectionHost,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  tab: RuntimeMobileSessionTerminalTab
): MobileTerminalProcess {
  const leaf = host.leaves.get(host.getLeafKey(tab.parentTabId, tab.leafId)) ?? null
  const liveLeafPtyId = leaf?.ptyId && isPtyLive(host, leaf.ptyId) ? leaf.ptyId : null
  const snapshotPty = liveLeafPtyId ? null : findSnapshotPty(host, snapshot, tab)
  return {
    leaf,
    liveLeafPtyId,
    liveLeafPty: liveLeafPtyId ? (host.ptysById.get(liveLeafPtyId) ?? null) : null,
    snapshotPty,
    liveSnapshotPty:
      snapshotPty?.connected && isPtyLive(host, snapshotPty.ptyId) ? snapshotPty : null
  }
}

export function readMobileTerminalPaneEvidence(
  host: RuntimeMobileSessionProjectionHost,
  tab: RuntimeMobileSessionTerminalTab,
  paneKey: string,
  { leaf, liveLeafPtyId, liveLeafPty, snapshotPty }: MobileTerminalProcess,
  getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[],
  /** The tab's own name, withheld from split panes. */
  tabTitle: string | null | undefined
): MobileTerminalPaneEvidence {
  const panePty = liveLeafPty ?? snapshotPty
  // Use one main hook lookup for both headless title ownership and status to prevent divergence.
  const retained = host.getRetainedStatus(paneKey, panePty, tab, (key, handle) =>
    host.getStatusRows(key, handle)
  )
  const hookRow = selectRuntimeHookAgentRowForPane(getHookRowsForPane(paneKey))
  // Do not revive rejected persisted tab.ptyId; after restart it may name another pane and publish its title here.
  const trackerOnlyTitle = host.getTrackedTitle(liveLeafPtyId ?? snapshotPty?.ptyId ?? null)
  const displayLeaf = leaf
    ? getLeafDisplayRecord(leaf, host.getTitleDisplayClear(leaf.ptyId))
    : null
  const statusPty = panePty
    ? getPtyDisplayRecord(panePty, host.getTitleDisplayClear(panePty.ptyId))
    : null
  const leafTitle = displayLeaf
    ? getLatestAgentCandidateTitle(
        { title: displayLeaf.paneTitle, updatedAt: displayLeaf.paneTitleUpdatedAt },
        { title: displayLeaf.lastOscTitle, updatedAt: displayLeaf.lastOscTitleAt }
      )
    : null
  const titleEvidence =
    leafTitle ?? (snapshotPty && statusPty ? getLatestPtyTitle(statusPty) : null)
  const ownerRecord = resolvePaneAgentOwnerRecord({
    // Renderer omission is authoritative: PTY launch provenance outlives agent exit.
    launchAgent: tab.launchAgent ?? panePty?.launchAgent ?? null,
    // Why: a retained OMP hook stays stable while wrapper foreground reads can report Pi.
    hookAgent:
      tab.agentStatus?.agentType ?? hookRow.agentType ?? retained?.payload.agentType ?? null
  })
  return {
    retained,
    hookRow,
    displayLeaf,
    statusPty,
    titleEvidence,
    liveTitle: trackerOnlyTitle ?? titleEvidence ?? tabTitle ?? tab.title,
    ownerAgent: ownerRecord?.agent ?? panePty?.foregroundAgent ?? null,
    ownerOptions: { ownerIsLaunch: ownerRecord?.ownerIsLaunch === true }
  }
}
