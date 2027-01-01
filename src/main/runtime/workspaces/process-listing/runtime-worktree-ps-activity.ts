import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeSyncedTab } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeWorktreePsSummary,
  RuntimeWorktreeStatus
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getWorkspaceSessionTabActivityIds } from '#shared/workspace-session/workspace-session-tab-activity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import {
  connectionEvidenceHostId,
  markActiveWorktreePsSummaries,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'
import {
  getLatestPtyTitle,
  getLeafDisplayRecord,
  getLeafWorktreeStatus,
  getPtyDisplayRecord,
  getSavedTabWorktreeStatus,
  maxTimestamp,
  mergeWorktreeSummaryStatus,
  type TitleDisplayClear
} from './runtime-worktree-status-projection'
import { worktreeIdsEqual } from '#shared/worktree/id'
import { readTerminalTailPreview } from '../../terminal/output/tail/terminal-tail-state'
import type { PtyPane, PtyPaneOf } from '../../terminal/surface/pty-pane-query'

/** A live terminal whose title reads working or needs-permission, kept per pane so agent rows can suppress it. */
export type RuntimeTerminalTitleEvidence = {
  status: 'working' | 'permission'
  paneKey: string | null
  ptyId: string | null
  tabId: string | null
}

export function applyRuntimeWorktreePsTerminalActivity(args: {
  freshPtyLiveness: ReadonlySet<string> | null
  /** Filled with every PTY this pass counts as live. */
  countedPtyIds: Set<string>
  leaves: Iterable<RuntimeLeafRecord>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  tabs: ReadonlyMap<string, RuntimeSyncedTab>
  session: WorkspaceSessionState | null | undefined
  getPaneKey: (leaf: RuntimeLeafRecord) => string
  paneOf: PtyPaneOf
  getTitleDisplayClear: (ptyId: string) => TitleDisplayClear | null
  getSummary: RuntimeWorktreePsSummaryLookup
}): Map<RuntimeWorktreePsSummary, RuntimeTerminalTitleEvidence[]> {
  const titleEvidence = new Map<RuntimeWorktreePsSummary, RuntimeTerminalTitleEvidence[]>()
  const saved = indexSavedTabs(args.session)
  const isLive = (ptyId: string): boolean =>
    args.freshPtyLiveness === null || args.freshPtyLiveness.has(ptyId)
  const countedPtyIds = args.countedPtyIds
  for (const leaf of args.leaves) {
    if (!leaf.ptyId || !leaf.connected || !isLive(leaf.ptyId)) {
      continue
    }
    const freshOwner = args.ptysById.get(leaf.ptyId)
    if (
      args.freshPtyLiveness !== null &&
      freshOwner?.connected &&
      !worktreeIdsEqual(freshOwner.worktreeId, leaf.worktreeId)
    ) {
      continue
    }
    const summary = args.getSummary(leaf.worktreeId, ptyRecordHostId(freshOwner))
    if (!summary) {
      continue
    }
    countedPtyIds.add(leaf.ptyId)
    const isLatest = countLiveTerminal(summary, leaf)
    const leafStatus = getLeafWorktreeStatus(
      getLeafDisplayRecord(leaf, args.getTitleDisplayClear(leaf.ptyId)),
      args.tabs.get(leaf.tabId)?.title ?? null
    )
    if (leafStatus === 'working' || leafStatus === 'permission') {
      addTerminalTitleEvidence(titleEvidence, summary, {
        status: leafStatus,
        paneKey: args.getPaneKey(leaf),
        ptyId: leaf.ptyId,
        tabId: leaf.tabId
      })
    }
    showTerminalState(summary, leaf, leafStatus, isLatest)
  }
  for (const pty of args.ptysById.values()) {
    if (!pty.connected || countedPtyIds.has(pty.ptyId) || !isLive(pty.ptyId)) {
      continue
    }
    const savedTabId = saved.tabIdByPtyId.get(pty.ptyId)
    const displayTitle = getLatestPtyTitle(
      getPtyDisplayRecord(pty, args.getTitleDisplayClear(pty.ptyId))
    )
    const recorded = args.paneOf(pty)
    const owner = unmountedPtyOwner(
      pty,
      recorded,
      savedTabId,
      displayTitle,
      args.freshPtyLiveness !== null,
      saved
    )
    if (!owner) {
      continue
    }
    const summary = args.getSummary(owner.worktreeId, ptyRecordHostId(pty))
    if (!summary) {
      continue
    }
    countedPtyIds.add(pty.ptyId)
    const isLatest = countLiveTerminal(summary, pty)
    const ptyStatus = getSavedTabWorktreeStatus(owner.title, true)
    if (ptyStatus === 'working' || ptyStatus === 'permission') {
      addTerminalTitleEvidence(titleEvidence, summary, {
        status: ptyStatus,
        paneKey: recorded.paneKey,
        ptyId: pty.ptyId,
        tabId: recorded.tabId ?? savedTabId ?? null
      })
    }
    showTerminalState(summary, pty, ptyStatus, isLatest)
  }
  return titleEvidence
}

type TabOwner = { worktreeId: string; title: string }

/** What a saved session says about its tabs: who owns each, and which one held a PTY. */
type SavedTabs = {
  ownerByTabId: ReadonlyMap<string, TabOwner>
  tabIdByPtyId: ReadonlyMap<string, string>
  hasLayout: (tabId: string) => boolean
}

function indexSavedTabs(session: WorkspaceSessionState | null | undefined): SavedTabs {
  const ownerByTabId = new Map<string, TabOwner>()
  for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      ownerByTabId.set(tab.id, { worktreeId, title: tab.title })
    }
  }
  const layouts = session?.terminalLayoutsByTabId ?? {}
  const tabIdByPtyId = new Map<string, string>()
  for (const [tabId, layout] of Object.entries(layouts)) {
    for (const ptyId of Object.values(layout?.ptyIdsByLeafId ?? {})) {
      if (ptyId) {
        tabIdByPtyId.set(ptyId, tabId)
      }
    }
  }
  return { ownerByTabId, tabIdByPtyId, hasLayout: (tabId) => Object.hasOwn(layouts, tabId) }
}

/** The worktree that a live PTY with no mounted pane counts for; null when nothing places it. */
function unmountedPtyOwner(
  pty: RuntimePtyWorktreeRecord,
  pane: PtyPane,
  savedTabId: string | undefined,
  displayTitle: string | null,
  livenessProven: boolean,
  saved: SavedTabs
): TabOwner | null {
  const parsedPane = parsePaneKey(pane.paneKey ?? '')
  const savedOwner = savedTabId ? saved.ownerByTabId.get(savedTabId) : undefined
  if (livenessProven) {
    return { worktreeId: pty.worktreeId, title: savedOwner?.title ?? displayTitle ?? '' }
  }
  if (savedOwner) {
    return savedOwner
  }
  if (savedTabId && pane.tabId === savedTabId) {
    return { worktreeId: pty.worktreeId, title: displayTitle ?? '' }
  }
  // A saved layout that does not name this PTY outranks the pane its record names.
  if (pane.tabId === null || saved.hasLayout(pane.tabId) || parsedPane?.tabId !== pane.tabId) {
    return null
  }
  const paneOwner = saved.ownerByTabId.get(pane.tabId)
  return {
    worktreeId: paneOwner?.worktreeId ?? pty.worktreeId,
    title: paneOwner?.title ?? displayTitle ?? ''
  }
}

/** True when the terminal has the latest output of its worktree so far. */
function countLiveTerminal(
  summary: RuntimeWorktreePsSummary,
  terminal: RuntimeLeafRecord | RuntimePtyWorktreeRecord
): boolean {
  const previousLastOutputAt = summary.lastOutputAt
  summary.liveTerminalCount += 1
  summary.hasAttachedPty = true
  summary.hasHostSidebarActivity = true
  summary.lastOutputAt = maxTimestamp(summary.lastOutputAt, terminal.lastOutputAt)
  return (terminal.lastOutputAt ?? -1) >= (previousLastOutputAt ?? -1)
}

function showTerminalState(
  summary: RuntimeWorktreePsSummary,
  terminal: RuntimeLeafRecord | RuntimePtyWorktreeRecord,
  status: RuntimeWorktreeStatus,
  isLatest: boolean
): void {
  mergeWorktreeSummaryStatus(summary, status)
  if (summary.preview.length === 0 || isLatest) {
    summary.preview = readTerminalTailPreview(terminal) || summary.preview
  }
}

function addTerminalTitleEvidence(
  evidenceByRow: Map<RuntimeWorktreePsSummary, RuntimeTerminalTitleEvidence[]>,
  summary: RuntimeWorktreePsSummary,
  evidence: RuntimeTerminalTitleEvidence
): void {
  const existing = evidenceByRow.get(summary)
  if (existing) {
    existing.push(evidence)
  } else {
    evidenceByRow.set(summary, [evidence])
  }
}

/** The host a PTY record proves: its SSH connection, else this Orca. A missing record proves none. */
export function ptyRecordHostId(
  pty: Pick<RuntimePtyWorktreeRecord, 'connectionId'> | undefined
): ExecutionHostId | undefined {
  return pty ? connectionEvidenceHostId(pty.connectionId) : undefined
}

export function applyRuntimeWorktreePsSessionActivity(args: {
  store: Pick<RuntimeStore, 'getWorkspaceSession'> | null
  summaries: Map<string, RuntimeWorktreePsSummary>
  repoById: ReadonlyMap<string, Repo>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  tabs: ReadonlyMap<string, RuntimeSyncedTab>
  paneOf: PtyPaneOf
  /** Non-minting: a listing must not issue handles, only recognise the ones already bound. */
  getTerminalHandlesForPty: (ptyId: string) => readonly string[]
  /** A chat this host slept does not keep its workspace awake; unknown chats still do. */
  readChatStatus?: Parameters<typeof getWorkspaceSessionTabActivityIds>[1]
  getSummary: RuntimeWorktreePsSummaryLookup
}): {
  mirroredWorktreeIdByTabId: Map<string, string>
  savedAgentRecords: SleepingAgentSessionRecord[]
  connectedPtyEvidence: {
    tabIds: Set<string>
    paneKeys: Set<string>
    ptyIdByTerminalHandle: Map<string, string>
    terminalHandleByPaneKey: Map<string, string>
  }
} {
  const mirroredWorktreeIdByTabId = new Map<string, string>()
  const sessionsByHostId = new Map<ExecutionHostId, WorkspaceSessionState>()
  for (const summary of args.summaries.values()) {
    const repo = args.repoById.get(summary.repoId)
    // Same-id repos on two hosts share one repoById entry; the row's own host names its session.
    const hostId = summary.hostId ?? (repo ? getRepoExecutionHostId(repo) : 'local')
    const session = args.store?.getWorkspaceSession(hostId)
    if (session) {
      sessionsByHostId.set(hostId, session)
    }
  }
  const savedAgentRecords: SleepingAgentSessionRecord[] = []
  // Each host's session names that host's copy of a same-id workspace.
  for (const [hostId, session] of sessionsByHostId) {
    savedAgentRecords.push(...Object.values(session.sleepingAgentSessionsByPaneKey ?? {}))
    const getSummary = (worktreeId: string) => args.getSummary(worktreeId, hostId)
    for (const [worktreeId, tabs] of Object.entries(session.tabsByWorktree ?? {})) {
      for (const tab of tabs) {
        mirroredWorktreeIdByTabId.set(tab.id, worktreeId)
      }
      if (tabs.length === 0) {
        continue
      }
      const summary = getSummary(worktreeId)
      if (summary && tabs.some((tab) => tab.ptyId && args.ptysById.get(tab.ptyId)?.connected)) {
        summary.hasHostSidebarActivity = true
      }
    }
    const lookup = hostId === LOCAL_EXECUTION_HOST_ID ? args.readChatStatus : undefined
    for (const worktreeId of getWorkspaceSessionTabActivityIds(session, lookup)) {
      const summary = getSummary(worktreeId)
      if (summary) {
        summary.hasHostSidebarActivity = true
      }
    }
  }
  markActiveWorktreePsSummaries(
    sessionsByHostId,
    (hostId) => args.store?.getWorkspaceSession(hostId),
    args.getSummary
  )
  for (const [tabId, tab] of args.tabs) {
    if (!mirroredWorktreeIdByTabId.has(tabId)) {
      mirroredWorktreeIdByTabId.set(tabId, tab.worktreeId)
    }
  }
  const connectedPtyEvidence = {
    tabIds: new Set<string>(),
    paneKeys: new Set<string>(),
    ptyIdByTerminalHandle: new Map<string, string>(),
    terminalHandleByPaneKey: new Map<string, string>()
  }
  // Every live terminal claims both the pane its env exported and the pane it shows in.
  const claimants = new Map<string, Set<string>>()
  const claim = (paneKey: string | null | undefined, ptyId: string) => {
    if (paneKey) {
      claimants.set(paneKey, (claimants.get(paneKey) ?? new Set()).add(ptyId))
    }
  }
  const settled: { ptyId: string; paneKey: string }[] = []
  for (const pty of args.ptysById.values()) {
    if (!pty.connected) {
      continue
    }
    const { tabId, paneKey } = args.paneOf(pty)
    if (tabId) {
      connectedPtyEvidence.tabIds.add(tabId)
    }
    if (paneKey) {
      connectedPtyEvidence.paneKeys.add(paneKey)
    }
    claim(pty.spawnPaneKey, pty.ptyId)
    claim(paneKey, pty.ptyId)
    // Its hook rows are filed under the exported key, so only a terminal still in that pane names them.
    if (paneKey && pty.spawnPaneKey === paneKey) {
      settled.push({ ptyId: pty.ptyId, paneKey })
    }
    for (const terminalHandle of args.getTerminalHandlesForPty(pty.ptyId)) {
      connectedPtyEvidence.ptyIdByTerminalHandle.set(terminalHandle, pty.ptyId)
    }
  }
  // A pane no other live terminal exported or shows; every handle of its one PTY drives the same process.
  for (const { ptyId, paneKey } of settled) {
    const handle =
      claimants.get(paneKey)?.size === 1 ? args.getTerminalHandlesForPty(ptyId)[0] : undefined
    if (handle) {
      connectedPtyEvidence.terminalHandleByPaneKey.set(paneKey, handle)
    }
  }
  return { mirroredWorktreeIdByTabId, connectedPtyEvidence, savedAgentRecords }
}
