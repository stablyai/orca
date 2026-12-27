import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  readAgentAttentionUnreadReason,
  type ReadableAgentAttentionUnread
} from '@/attention/agent-attention-contract'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import { resolveWorktreeStatus } from '@/lib/workspace/activity/worktree-status'
import type { TitleDerivedPaneForeground } from '@/lib/workspace/activity/title-derived-pane-agent-identity'

import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentListStatus } from '../../../../../shared/agent-status/presentation/agent-list-status'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { resolveProgramStatusPresentation } from '../../../../../shared/program-status/presentation'
import { chatWork } from '@/lib/agent-status/presentation/chat-background-activity'
import { terminalActivityPanes, type ActivityPane } from './terminal-tab-activity-panes'
import {
  type WorktreeStatus,
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  type AgentPaneActivityFlags
} from '#shared/worktree/row-display/worktree-status-rollup'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'

// Share sidebar pane-state resolution, excluding worktree-only retained-done promotion.
export type TerminalTabActivityStatus = WorktreeStatus

type ProgressRingStatus = Extract<TerminalTabActivityStatus, 'working' | 'permission'>

type PaneProgramProgress = { progress: number; updatedAt: number }

export type TerminalTabActivityFlags = AgentPaneActivityFlags & {
  chatChildren?: ReturnType<typeof chatWork>
  paneIds: Set<string>
  /** Panes whose row went stale; suppress generated permission labels only. */
  stalePaneIds: Set<string>
  /** Newest program progress per status it would drive, so ring tone and percent share a pane. */
  programProgress: Partial<Record<ProgressRingStatus, PaneProgramProgress>>
}

type FlagsCache = {
  index: ReturnType<typeof terminalActivityPanes>
  epoch: number | undefined
  now: number
  results: Map<string, TerminalTabActivityFlags>
}

const singlePaneFlags = new WeakMap<
  AgentStatusEntry,
  { paneId: string; fresh: boolean; flags: TerminalTabActivityFlags }
>()
let flagsCache: FlagsCache | undefined

export function getTerminalTabActivityFlags(
  statuses: AcceptedAgentStatuses | undefined,
  epoch: number | undefined,
  tabId: string
): TerminalTabActivityFlags | undefined {
  if (!statuses) {
    return undefined
  }
  const cache = flagsCache
  if (
    cache &&
    cache.index.statuses === statuses &&
    cache.epoch === epoch &&
    cache.index.pending === statuses.replacementCount &&
    !statuses.projection.acceptedRowsChangedSince(cache.index.cursor)
  ) {
    return cache.results.get(tabId) ?? resolvePaneFlags(cache, tabId)
  }
  return resolvePaneFlags(resetFlagsCache(statuses, epoch), tabId)
}

function resetFlagsCache(statuses: AcceptedAgentStatuses, epoch: number | undefined): FlagsCache {
  flagsCache = {
    now: Date.now(),
    index: terminalActivityPanes(statuses, flagsCache?.index),
    epoch,
    results: new Map()
  }
  return flagsCache
}

function resolvePaneFlags(cache: FlagsCache, tabId: string): TerminalTabActivityFlags | undefined {
  const panes = cache.index.byTab.get(tabId)
  if (!panes) {
    return undefined
  }
  const flags = readFlags(cache.index.statuses, panes, cache.now)
  cache.results.set(tabId, flags)
  return flags
}

function readFlags(
  statuses: AcceptedAgentStatuses,
  panes: readonly ActivityPane[],
  now: number
): TerminalTabActivityFlags {
  let flags: TerminalTabActivityFlags | undefined
  for (const { key, paneId } of panes) {
    const entry = statuses.get(key)
    if (!entry) {
      continue
    }
    const fresh = isAgentStatusFresh(entry, now)
    // A single pane owns its flags. Split tabs combine panes in status order to break progress ties.
    if (panes.length === 1) {
      const previous = singlePaneFlags.get(entry)
      if (previous?.paneId === paneId && previous.fresh === fresh) {
        return previous.flags
      }
    }
    flags ??= emptyFlags()
    if (entry.restoredUnconfirmed) {
      flags.paneIds.add(paneId)
    } else if (!fresh) {
      flags.stalePaneIds.add(paneId)
    } else {
      flags.paneIds.add(paneId)
      applyAgentPaneActivityFlags(flags, entry)
      recordPaneProgramProgress(flags, entry)
      flags.chatChildren ??= chatWork(entry)
    }
    if (panes.length === 1) {
      singlePaneFlags.set(entry, { paneId, fresh, flags })
    }
  }
  return flags ?? emptyFlags()
}

function emptyFlags(): TerminalTabActivityFlags {
  return {
    ...createAgentPaneActivityFlags(),
    paneIds: new Set(),
    stalePaneIds: new Set(),
    programProgress: {}
  }
}

// Mirrors applyAgentPaneActivityFlags: monitoring and verdict-marked rows drive no ring status.
function progressRingStatusForEntry(entry: AgentStatusEntry): ProgressRingStatus | null {
  if (entry.state === 'blocked' || entry.state === 'waiting') {
    return 'permission'
  }
  return entry.state === 'working' &&
    entry.workingMode !== 'monitoring' &&
    agentVerdictDisplayMark(entry) === null
    ? 'working'
    : null
}

function recordPaneProgramProgress(flags: TerminalTabActivityFlags, entry: AgentStatusEntry): void {
  const progress = resolveProgramStatusPresentation(entry).progress
  const status = progress === undefined ? null : progressRingStatusForEntry(entry)
  if (progress === undefined || status === null) {
    return
  }
  // A split tab with several reporting panes shows the most recently updated one.
  const current = flags.programProgress[status]
  if (!current || current.updatedAt < entry.updatedAt) {
    flags.programProgress[status] = { progress, updatedAt: entry.updatedAt }
  }
}

const EMPTY_PANE_IDS: ReadonlySet<string> = new Set()

type TerminalTabActivityInput = {
  // Carry launchAgent to attribute providerless spinner titles; omitting this optional field compiles but loses the status signal.
  tab: Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>
  agentStatusByPaneKey?: AcceptedAgentStatuses
  // Freshness epochs invalidate cached flags even when pane-map identity is unchanged.
  agentStatusEpoch?: number
  runtimePaneTitlesByTabId?: Record<string, Record<number, string>>
  ptyIdsByTabId?: Record<string, string[]>
  terminalLayout?: TerminalLayoutSnapshot
  paneForegroundAgentByPaneKey?: Record<string, TitleDerivedPaneForeground>
}

/** Resolve fresh hook state and live title fallback like the sidebar, returning a primitive to avoid unrelated rerenders. */
export function resolveTerminalTabActivityStatus(
  {
    tab,
    agentStatusByPaneKey,
    agentStatusEpoch,
    runtimePaneTitlesByTabId,
    ptyIdsByTabId,
    terminalLayout,
    paneForegroundAgentByPaneKey
  }: TerminalTabActivityInput,
  resolved?: {
    flags: TerminalTabActivityFlags | undefined
    foreground: TerminalTabActivityInput['paneForegroundAgentByPaneKey']
  }
): TerminalTabActivityStatus {
  const flags = resolved
    ? resolved.flags
    : getTerminalTabActivityFlags(agentStatusByPaneKey, agentStatusEpoch, tab.id)
  return resolveWorktreeStatus({
    tabs: [tab],
    browserTabs: [],
    ptyIdsByTabId: ptyIdsByTabId ?? {},
    runtimePaneTitlesByTabId: runtimePaneTitlesByTabId ?? {},
    agentStatusPaneIdsByTabId: { [tab.id]: flags?.paneIds ?? EMPTY_PANE_IDS },
    stalePaneIdsByTabId: { [tab.id]: flags?.stalePaneIds ?? EMPTY_PANE_IDS },
    terminalLayoutsByTabId: terminalLayout ? { [tab.id]: terminalLayout } : undefined,
    paneForegroundAgentByPaneKey: resolved ? resolved.foreground : paneForegroundAgentByPaneKey,
    hasPermission: flags?.hasPermission ?? false,
    hasLiveWorking: flags?.hasLiveWorking ?? false,
    hasLiveMonitoring: flags?.hasLiveMonitoring ?? false,
    hasFailed: flags?.hasFailed ?? false,
    hasInterrupted: flags?.hasInterrupted ?? false,
    hasUnconfirmed: flags?.hasUnconfirmed ?? false,
    hasLiveDone: flags?.hasLiveDone ?? false
    // Why: retained/orchestration promotions are worktree-aggregate concerns;
    // a tab reflects its own live panes and title only.
  })
}

/** Use the newest progress from a pane driving this resolved state, sharing freshness and identity rules with activity flags. */
export function resolveTerminalTabProgramProgress(
  status: TerminalTabActivityStatus,
  flags: TerminalTabActivityFlags | undefined
): number | undefined {
  if (status !== 'working' && status !== 'permission') {
    return undefined
  }
  return flags?.programProgress[status]?.progress
}

/** True while the tab shows a live in-turn signal (spinner or needs-input). */
export function isTerminalTabActivityLive(status: TerminalTabActivityStatus): boolean {
  return status === 'working' || status === 'monitoring' || status === 'permission'
}

/** Map attention to state glyphs or unread bells; seen done and quiet activity leave identity icons unobscured. */
export type TerminalTabAttentionDotState =
  | 'working'
  | 'monitoring'
  | 'permission'
  | 'failed'
  | 'interrupted'
  | 'unconfirmed'

export type TerminalTabAttentionBadge = TerminalTabAttentionDotState | 'unread'

/** Share attention precedence across tab-strip and recent rows: live state, unread bell, then settled verdict. */
export function resolveTerminalTabAttentionBadge({
  status,
  hasUnread
}: {
  status: WorktreeStatus | null | undefined
  hasUnread: boolean
}): TerminalTabAttentionBadge | null {
  if (status === 'working' || status === 'permission' || status === 'monitoring') {
    return status
  }
  if (hasUnread) {
    return 'unread'
  }
  return status ? terminalTabActivityToAgentDotState(status) : null
}

/** Map a tab or pane status onto AgentStateDot's vocabulary (seen done and idle leave only the identity icon). */
export function terminalTabActivityToAgentDotState(
  status: TerminalTabActivityStatus
): TerminalTabAttentionDotState | null
export function terminalTabActivityToAgentDotState(
  status: TerminalTabActivityStatus | AgentListStatus
): TerminalTabAttentionDotState | 'blocked' | 'waiting' | null
export function terminalTabActivityToAgentDotState(
  status: TerminalTabActivityStatus | AgentListStatus
): TerminalTabAttentionDotState | 'blocked' | 'waiting' | null {
  switch (status) {
    case 'working':
    case 'monitoring':
    case 'permission':
    case 'blocked':
    case 'waiting':
    case 'failed':
    case 'interrupted':
    case 'unconfirmed':
      return status
    case 'done':
    case 'active':
    case 'inactive':
    case 'idle':
    case 'unverifiable':
      return null
  }
}

/** Bell or unacked agent completion — same sources the tab strip and floating launcher use. */
export function terminalTabHasUnreadActivity({
  terminalTabId,
  completionTabId = terminalTabId,
  unreadTerminalTabs,
  unreadAgentCompletionPanes
}: {
  terminalTabId: string
  /** The tab id the tab's pane keys name, when it differs (a minted chat tab). */
  completionTabId?: string
  unreadTerminalTabs: Record<string, ReadableAgentAttentionUnread>
  unreadAgentCompletionPanes: Record<string, ReadableAgentAttentionUnread>
}): boolean {
  return (
    readAgentAttentionUnreadReason(unreadTerminalTabs[terminalTabId]) !== null ||
    hasUnreadAgentCompletionForTerminalTab(unreadAgentCompletionPanes, completionTabId)
  )
}

// Why: production writes replace this map; WeakMap supports retained snapshots without pinning them.
let unreadAgentCompletionTabIdsBySnapshot = new WeakMap<
  Record<string, ReadableAgentAttentionUnread>,
  ReadonlySet<string>
>()

function getUnreadAgentCompletionTabIds(
  unreadAgentCompletionPanes: Record<string, ReadableAgentAttentionUnread>
): ReadonlySet<string> {
  const cached = unreadAgentCompletionTabIdsBySnapshot.get(unreadAgentCompletionPanes)
  if (cached) {
    return cached
  }

  // Why: every mounted tab runs this selector per store write; index each immutable marker snapshot once.
  const tabIds = new Set<string>()
  for (const paneKey of Object.keys(unreadAgentCompletionPanes)) {
    if (!unreadAgentCompletionPanes[paneKey]) {
      continue
    }
    const separatorIndex = paneKey.indexOf(':')
    tabIds.add(separatorIndex === -1 ? paneKey : paneKey.slice(0, separatorIndex))
  }
  unreadAgentCompletionTabIdsBySnapshot.set(unreadAgentCompletionPanes, tabIds)
  return tabIds
}

/** Match pane-level unread completion markers to their owning terminal tab. */
export function hasUnreadAgentCompletionForTerminalTab(
  unreadAgentCompletionPanes: Record<string, ReadableAgentAttentionUnread> | undefined,
  tabId: string
): boolean {
  return unreadAgentCompletionPanes
    ? getUnreadAgentCompletionTabIds(unreadAgentCompletionPanes).has(tabId)
    : false
}
