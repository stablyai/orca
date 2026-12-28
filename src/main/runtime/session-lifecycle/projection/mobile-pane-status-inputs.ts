import { resolvePaneAgentOwnerRecord } from '#shared/agent-status/identity/pane-agent-owner'
import { normalizeCompatibleAgentTitleForOwner } from '#shared/agent-status/title/agent-title-owner'
import { agentStatusAuthorityObservedAt } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { pickPaneRowFacets } from '#shared/program-status/user-attention'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeAgentRowSnapshot } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { HookLiveAgentRow } from '../../workspaces/process-listing/hook-live-agent-row'
import {
  classifyAgentTitle,
  getLatestAgentCandidate,
  getLatestPtyTitle,
  terminalTitleBlocksExplicitAgentStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import {
  selectRuntimeHookAgentRowForPane,
  type RuntimeHookAgentRowLookup
} from './runtime-mobile-agent-status-projection'
import { publishedSessionFields } from './published-session-fields'

export type RuntimeMobileAgentStatusHost = {
  getPaneKey(tab: RuntimeMobileSessionTerminalTab): string
  getLeaf(tab: RuntimeMobileSessionTerminalTab): RuntimeLeafRecord | null
  getTrackedTitle(ptyId: string | null): string | null
  /** Wall clock of the PTY's latest live OSC title; seeded restore titles leave it unset. */
  getPtyTitleObservedAtEpochMs?(ptyId: string | null): number | null
  /** When main started the PTY's current process; null when it attached to a running one. */
  getPtyProcessStartedAtEpochMs?(ptyId: string): number | null
}

/** What the status rules share about one pane's agent; a rule asks the host for a time only it needs. */
export type MobilePaneStatusInputs = {
  pty: RuntimePtyWorktreeRecord | null
  leaf: RuntimeLeafRecord | null
  retained: RuntimeAgentRowSnapshot | null
  hookRow: RuntimeHookAgentRowLookup
  /** The pane's newest title, trimmed; it may name a shell or folder rather than an agent. */
  paneTitle: string | null
  hasNonAgentTitle: boolean
  ownerAgent: AgentType | null
  ownerOptions: { ownerIsLaunch: boolean }
  /** The turn a client was last shown; a later resume-identity row is not a turn. */
  shownTurn: RuntimeAgentRowSnapshot | HookLiveAgentRow | AgentStatusIpcPayload | null
  newestHookEvidenceAt: number
  /** Fields every published row of this pane carries, whichever rule produced it. */
  rowFields: Pick<
    AgentStatusEntry,
    | 'paneKey'
    | 'terminalHandle'
    | 'tabId'
    | 'terminalTitle'
    | 'stateHistory'
    | 'providerSession'
    | 'executionHost'
    | 'orcaSessionId'
    | 'userAttention'
  >
}

/** Null when nothing says an agent runs here, or a shell title says it is gone. */
export function readMobilePaneStatusInputs(
  pty: RuntimePtyWorktreeRecord | null,
  tab: RuntimeMobileSessionTerminalTab,
  terminalHandle: string | null,
  retained: RuntimeAgentRowSnapshot | null,
  getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[],
  host: RuntimeMobileAgentStatusHost
): MobilePaneStatusInputs | null {
  const paneKey = host.getPaneKey(tab)
  // Only full hook payload carries provider session identity; headless has no renderer tab.agentStatus, so native chat needs this path.
  const hookRows = getHookRowsForPane(paneKey)
  const newestRow = newestHookRow(hookRows)
  const hookRow = withAskingAgent(selectRuntimeHookAgentRowForPane(hookRows), newestRow)
  // Check hook evidence even without PTY status: headless hook-only agents may never publish recognized titles.
  if (!pty?.lastAgentStatus && !retained && !hookRow.agentType && !hookRow.providerSession) {
    return null
  }
  const leaf = host.getLeaf(tab)
  const trackerOnlyTitle = host.getTrackedTitle(pty?.ptyId ?? leaf?.ptyId ?? null)
  const newestTitle = newestPaneTitle(pty, leaf, host)
  const paneTitle = newestTitle?.title?.trim() || null
  const hasNonAgentTitle = paneTitle !== null && classifyAgentTitle(paneTitle) !== 'agent'
  if (
    hasNonAgentTitle &&
    !agentOutlivesNonAgentTitle({
      pty,
      retained,
      hookRow,
      paneTitle,
      titleObservedAt: newestTitle?.observedAtEpochMs ?? null
    })
  ) {
    return null
  }
  // Why: a retained OMP hook stays stable while wrapper foreground reads can report Pi.
  const ownerRecord = resolvePaneAgentOwnerRecord({
    launchAgent: tab.launchAgent ?? pty?.launchAgent ?? null,
    hookAgent: retained?.payload.agentType ?? hookRow.agentType
  })
  const ownerAgent = ownerRecord?.agent ?? pty?.foregroundAgent ?? null
  const ownerOptions = { ownerIsLaunch: ownerRecord?.ownerIsLaunch === true }
  const terminalTitle = normalizeCompatibleAgentTitleForOwner(
    trackerOnlyTitle ?? (pty ? getLatestPtyTitle(pty) : paneTitle) ?? tab.title,
    ownerAgent,
    ownerOptions
  )
  return {
    pty,
    leaf,
    retained,
    hookRow,
    paneTitle,
    hasNonAgentTitle,
    ownerAgent,
    ownerOptions,
    shownTurn:
      retained ??
      hookRow.live ??
      hookRow.restored ??
      newestHookRow(hookRows.filter((row) => row.providerSessionOnly !== true)) ??
      newestHookRow(hookRows),
    newestHookEvidenceAt: Math.max(
      retained?.updatedAt ?? -Infinity,
      ...hookRows.map((row) => row.receivedAt)
    ),
    rowFields: {
      paneKey,
      ...(terminalHandle ? { terminalHandle } : {}),
      tabId: tab.parentTabId,
      terminalTitle,
      stateHistory: [],
      ...publishedSessionFields(hookRow.providerSession ? hookRow : retained),
      ...pickPaneRowFacets({ userAttention: (newestRow ?? retained)?.userAttention })
    }
  }
}

/** An ask waits for the person, so it and the agent that asked outlive the freshness the row's state needs. */
function withAskingAgent(
  fresh: RuntimeHookAgentRowLookup,
  newest: AgentStatusIpcPayload | null
): RuntimeHookAgentRowLookup {
  return fresh.agentType || !newest?.userAttention || !newest.agentType
    ? fresh
    : { ...fresh, agentType: newest.agentType }
}

function newestPaneTitle(
  pty: RuntimePtyWorktreeRecord | null,
  leaf: RuntimeLeafRecord | null,
  host: RuntimeMobileAgentStatusHost
): { title?: string | null; observedAtEpochMs: number | null } | null {
  // Pane titles win: a phone or CLI rename stamps pty.title with a name that says nothing of the agent.
  const leafTitle =
    leaf && (pty === null || leaf.ptyId === pty.ptyId)
      ? getLatestAgentCandidate(
          { title: leaf.paneTitle, updatedAt: leaf.paneTitleUpdatedAt, observedAtEpochMs: null },
          {
            title: leaf.lastOscTitle,
            updatedAt: leaf.lastOscTitleAt,
            observedAtEpochMs: host.getPtyTitleObservedAtEpochMs?.(leaf.ptyId) ?? null
          }
        )
      : null
  if (leafTitle || !pty) {
    return leafTitle
  }
  return getLatestAgentCandidate(
    {
      title: pty.title,
      updatedAt: pty.titleUpdatedAt,
      observedAtEpochMs: pty.titleObservedAtEpochMs ?? null
    },
    {
      title: pty.lastOscTitle,
      updatedAt: pty.lastOscTitleAt,
      observedAtEpochMs: pty.lastOscTitleEpochMs
    }
  )
}

/** Shell titles clear stuck spinners unless a hook still proves agent activity (#1437). */
function agentOutlivesNonAgentTitle({
  pty,
  retained,
  hookRow,
  paneTitle,
  titleObservedAt
}: Pick<MobilePaneStatusInputs, 'pty' | 'retained' | 'hookRow' | 'paneTitle'> & {
  titleObservedAt: number | null
}): boolean {
  const { live } = hookRow
  return (
    retained?.payload.interactivePrompt != null ||
    retained?.payload.toolName != null ||
    // Questions are never inherited between hook events, so one proves the agent is parked on a selector.
    live?.payload.interactivePrompt != null ||
    // A first-turn hook can arrive while the pre-launch shell title is still painted.
    (live?.payload.agentType != null &&
      titleObservedAt != null &&
      agentStatusAuthorityObservedAt(live) > titleObservedAt) ||
    // Headless hook-only agents need no recognized title. With PTY status, only shell/management proves release; Codex idle may use project name (#31136).
    ((!pty?.lastAgentStatus || !terminalTitleBlocksExplicitAgentStatus(paneTitle)) &&
      (hookRow.agentType != null || hookRow.providerSession != null))
  )
}

function newestHookRow(rows: readonly AgentStatusIpcPayload[]): AgentStatusIpcPayload | null {
  return rows.reduce<AgentStatusIpcPayload | null>(
    (newest, row) => (!newest || row.receivedAt > newest.receivedAt ? row : newest),
    null
  )
}
