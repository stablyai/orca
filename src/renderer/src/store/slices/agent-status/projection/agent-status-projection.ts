import type { AppState } from '../../../types'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import {
  readTerminalLeafAgentTypes,
  stageTerminalLeafAgentTypes
} from './agent-status-projection-terminal-types'
import { stageAcceptedAgentTransitions } from './agent-status-projection-transitions'
import type {
  AgentStatusChange,
  AgentStatusChangeListener
} from '../contracts/agent-status-contract'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { WorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
import type { WorktreeAttention } from '#shared/sidebar-list/sorting/smart-attention'
import type { TabAgentPane } from '@/lib/agent-session/tab-identity/tab-agent-status-index'
import {
  EMPTY_KEYS,
  EMPTY_ICONS,
  EMPTY_SUMMARY,
  type DashboardCounts
} from './agent-status-projection-types'
import { AgentStatusProjectionState } from './agent-status-projection-state'
import {
  readProjectionAttention,
  readProjectionMobileSnapshots
} from './agent-status-projection-reads'
import { classifyPaneKeyLiveness } from '../live-status/agent-status-capacity-eviction'
import { projectionEvictionKeys } from './agent-status-projection-capacity'
import { captureProjectionState } from './agent-status-projection-capture'
import { stageProjectionTopology } from './agent-status-projection-topology'
import { stageProjectionRows } from './agent-status-projection-rows'
import { stageProjectionCounts } from './agent-status-projection-counts'
import {
  detectProjectionSenderChanges,
  isAgentStatusProjectionNoop
} from './agent-status-projection-noop'
import { publishProjectionTopology } from './agent-status-projection-publish-topology'
import { publishProjectionRows } from './agent-status-projection-publish-rows'
import { publishProjectionArrangement } from './agent-status-projection-publish-arrangement'
import { notifyProjectionListeners } from './agent-status-projection-notify'

import { parseLegacyNumericPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { KeyedChangeJournal } from '#shared/collections/keyed-change-journal'

const EMPTY_DASHBOARD_ROWS: DashboardAgentRow[] = []
const EMPTY_ENTRIES: AgentStatusEntry[] = []
type PreparedAgentProjection = { changed: boolean; commit: () => void }
const UNCHANGED: PreparedAgentProjection = { changed: false, commit: () => {} }

/** Live keyed derivatives; historical views capture explicitly. */
export class AgentStatusProjection {
  private data = new AgentStatusProjectionState()
  private changes = new KeyedChangeJournal()
  private acceptedCursor = 0
  private worktreeJournal = new KeyedChangeJournal()
  /** Workspaces whose rows, arrangement or summary moved, by commit; null when any may have. */
  readonly worktreeChanges: Pick<KeyedChangeJournal, 'cursor' | 'since'> = this.worktreeJournal
  changeCursor(): number {
    return this.changes.cursor()
  }
  // Foreground agents and titles can advance the projection without changing any accepted row.
  acceptedRowsChangedSince(cursor: number): boolean {
    return this.acceptedCursor > cursor
  }
  changesSince(cursor: number): ReadonlySet<string> | null {
    return this.changes.since(cursor)
  }
  get display() {
    return this.data.display
  }
  dashboardCounts(): DashboardCounts {
    return this.data.dashboardTotals
  }
  terminalLeafAgentTypes(tabId: string) {
    return readTerminalLeafAgentTypes(this.data, tabId)
  }
  hasActiveAgents(): boolean {
    return this.data.activeAgentCount > 0
  }
  subscribeTransitions(listener: AgentStatusChangeListener): () => void {
    this.data.transitionListeners.add(listener)
    return () => this.data.transitionListeners.delete(listener)
  }
  subscribeChanges(listener: (keys: ReadonlySet<string> | null) => void): () => void {
    this.data.changeListeners.add(listener)
    return () => this.data.changeListeners.delete(listener)
  }
  /** Accepted keys published but not yet delivered to change listeners; null while unknown. */
  pendingChangedKeys(): ReadonlySet<string> | null {
    return this.data.fullResync || this.data.notifying ? null : this.data.changedKeys
  }
  subscribe(channel: string, listener: () => void): () => void {
    const listeners = this.data.listeners.get(channel) ?? new Set()
    listeners.add(listener)
    this.data.listeners.set(channel, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        this.data.listeners.delete(channel)
      }
    }
  }
  notify(): void {
    notifyProjectionListeners(this.data)
  }
  mobileSource(key: string, tabId: string) {
    const worktreeId = this.data.mobileOwners.get(key)
    const tab = this.data.tabs.get(tabId)
    return worktreeId && tab ? { worktreeId, tab } : undefined
  }
  tabKeys(tabId: string): Iterable<string> {
    return this.data.acceptedByTab.get(tabId) ?? EMPTY_KEYS
  }
  titleKeys(tabId: string): Iterable<string> {
    return this.data.fallbackByTab.get(tabId) ?? EMPTY_KEYS
  }
  orphanKeys(owner: string): Iterable<string> {
    return this.data.orphansByOwner.get(owner) ?? EMPTY_KEYS
  }
  handleKeys(handle: string): Iterable<string> {
    return this.data.keysByHandle.get(handle) ?? EMPTY_KEYS
  }
  tabBar(): typeof this.data.tabProjection {
    return this.data.tabProjection
  }
  hasFreshEvidence(): boolean {
    return this.data.freshEvidence > 0
  }
  row(key: string): DashboardAgentRow | undefined {
    return this.data.rows.get(key)
  }
  rowOwnersRevision(): number {
    return this.data.rowOwnersRevision
  }
  rowWorktree(key: string): string | undefined {
    return this.data.ownerForSource.get(key) ?? this.data.rows.get(key)?.tab.worktreeId
  }
  keys(worktreeId: string): readonly string[] {
    return this.data.worktrees.get(worktreeId)?.arrangement ?? EMPTY_KEYS
  }
  revision(worktreeId: string): number {
    return this.data.worktrees.get(worktreeId)?.revision ?? 0
  }
  summary(worktreeId: string): WorktreeAgentActivitySummary {
    return this.data.worktrees.get(worktreeId)?.summary ?? EMPTY_SUMMARY
  }
  /** Exclude only proven foreign panes. Working panes without a display row still block. */
  hasLiveWorkingIn(worktreeId: string, ownedKeys: readonly string[]): boolean {
    const bucket = this.data.worktrees.get(worktreeId)
    if (!bucket?.summary.hasLiveWorking || ownedKeys === bucket.arrangement) {
      return bucket?.summary.hasLiveWorking ?? false
    }
    const owned = new Set(ownedKeys)
    let remaining = bucket.counts.get('hasLiveWorking') ?? 0
    for (const key of bucket.arrangement) {
      const source = this.data.contributions.get(key)
      if (
        source?.worktreeId === worktreeId &&
        source.flags.includes('hasLiveWorking') &&
        !owned.has(key)
      ) {
        remaining--
      }
    }
    return remaining > 0
  }
  tabPanes(tabId: string, done: boolean): readonly TabAgentPane[] {
    const icons = this.data.iconsByTab.get(tabId)
    if (!icons) {
      return EMPTY_ICONS
    }
    const field = done ? 'doneOutput' : 'liveOutput'
    return (icons[field] ??= [...icons[done ? 'done' : 'live']]
      .sort((a, b) => this.data.ranks.get(a)! - this.data.ranks.get(b)!)
      .map((key) => this.data.icons.get(key)!.pane))
  }
  list(worktreeId: string): DashboardAgentRow[] {
    const keys = this.keys(worktreeId)
    if (keys.length === 0) {
      return EMPTY_DASHBOARD_ROWS
    }
    const revision = this.revision(worktreeId),
      cached = this.data.fullRows.get(worktreeId)
    if (cached?.revision === revision) {
      return cached.rows
    }
    const rows: DashboardAgentRow[] = []
    for (let i = 0; i < keys.length; i += 1) {
      rows.push(this.data.rows.get(keys[i])!)
    }
    this.data.fullRows.set(worktreeId, { revision, rows })
    return rows
  }
  /** Cached by revision alone, so `statuses` must be this projection's own map. */
  entries(worktreeId: string, statuses: ReadonlyMap<string, AgentStatusEntry>): AgentStatusEntry[] {
    const keys = this.keys(worktreeId)
    if (keys.length === 0) {
      return EMPTY_ENTRIES
    }
    const revision = this.revision(worktreeId),
      cached = this.data.fullEntries.get(worktreeId)
    if (cached?.revision === revision) {
      return cached.entries
    }
    const result: AgentStatusEntry[] = []
    for (let i = 0; i < keys.length; i += 1) {
      const row = statuses.get(keys[i])
      if (row) {
        result.push(row)
      }
    }
    this.data.fullEntries.set(worktreeId, { revision, entries: result })
    return result
  }
  attention(worktreeId: string, lastActivityAt = 0, now = Date.now()): WorktreeAttention {
    return readProjectionAttention(this.data, worktreeId, lastActivityAt, now)
  }
  mobileSnapshots(
    statuses: AppState['agentStatusByPaneKey']
  ): ReadonlyMap<string, ReadonlyMap<string, AgentStatusEntry>> {
    return readProjectionMobileSnapshots(this.data, statuses)
  }
  isLivePaneKey(key: string, layouts: AppState['terminalLayoutsByTabId']): boolean {
    return (
      classifyPaneKeyLiveness(layouts, this.data.represented, this.data.tabWorktrees)(key) ===
      'live'
    )
  }
  /** The pane a `tabId:N` status provably names: the one in that live slot. */
  legacyPaneKey(key: string): string | null {
    const legacy = parseLegacyNumericPaneKey(key)
    const inSlot = (rowKey: string): boolean =>
      this.data.fallbackRows.get(rowKey)?.runtimePaneId === Number(legacy?.numericPaneId)
    return (
      [...(this.data.fallbackByTab.get(legacy?.tabId ?? '') ?? EMPTY_KEYS)].find(inSlot) ?? null
    )
  }
  noteForgotten(key: string, chat = false): void {
    this.data.noteForgotten(key, chat)
  }
  clearForgotten(key: string): void {
    this.data.clearForgotten(key)
  }
  forgotten(chat = false): Set<string> {
    return (chat ? this.data.forgottenChats : this.data.forgotten).keys
  }
  evictionKeys(
    statuses: AppState['agentStatusByPaneKey'],
    layouts: AppState['terminalLayoutsByTabId'],
    protectedKey: string,
    now: number,
    max: number,
    activeWorktreeId: string | null = null
  ): string[] {
    return projectionEvictionKeys(
      this.data,
      statuses,
      layouts,
      protectedKey,
      now,
      max,
      activeWorktreeId
    )
  }
  capture(): AgentStatusProjection {
    const captured = new AgentStatusProjection()
    captured.data = captureProjectionState(this.data)
    return captured
  }
  prepare(
    state: AppState,
    changes: readonly AgentStatusChange[],
    refreshKeys: readonly string[] = [],
    fullResync = false
  ): PreparedAgentProjection {
    const data = this.data
    if (isAgentStatusProjectionNoop(data, state, changes, refreshKeys, fullResync)) {
      const previous = data.inputs
      const { unifiedTabsByWorktree } = state
      if (!previous || previous.unifiedTabsByWorktree === unifiedTabsByWorktree) {
        return UNCHANGED
      }
      // Accept non-chat edits at commit so later writes don't rescan the same tab buckets.
      return {
        changed: false,
        commit: () => {
          data.inputs = { ...previous, unifiedTabsByWorktree }
        }
      }
    }
    const topology = stageProjectionTopology(data, state, changes, refreshKeys)
    const publishTerminalTypes = stageTerminalLeafAgentTypes(data, state, topology.changedKeys)
    const publishTransitions = stageAcceptedAgentTransitions(data, state, changes)
    const rows = stageProjectionRows(data, state, topology)
    const { senderLocationsChanged, movedSenders } = detectProjectionSenderChanges(
      data,
      topology.previous,
      state,
      changes
    )
    const publishCounts = stageProjectionCounts(data, state, rows.prepared)
    const commit = (): void => {
      const changed = new Set(topology.changedKeys)
      for (const [key, next] of rows.prepared) {
        changed.add(key)
        for (const rowKey of data.rowsForSource.get(key) ?? []) {
          changed.add(rowKey)
        }
        for (const row of next.rows) {
          changed.add(row.paneKey)
        }
      }
      data.fullResync ||= fullResync
      if (fullResync) {
        data.forgotten.clear()
        data.forgottenChats.clear()
      }
      for (const key of refreshKeys) {
        data.notices.add(`status\0${key}`)
      }
      if (senderLocationsChanged) {
        data.notices.add('sender-locations')
      }
      for (const channel of movedSenders) {
        data.notices.add(channel)
      }
      publishCounts()
      publishTerminalTypes()
      publishTransitions()
      publishProjectionTopology(data, state, changes, topology, rows)
      const rowUpdates = publishProjectionRows(data, state, topology, rows)
      publishProjectionArrangement(data, state, topology, rows, rowUpdates)
      // Membership changes can move a key across commits a reader skipped.
      this.changes.publish(
        fullResync ||
          topology.moved.size > 0 ||
          changes.some(({ previous, current }) => !previous || !current)
          ? null
          : changed
      )
      if (fullResync || changes.length > 0) {
        this.acceptedCursor = this.changes.cursor()
      }
      // Cleared only once published, so a commit that threw part-way hands its workspaces to the next.
      if (fullResync || data.touchedWorktrees.size) {
        this.worktreeJournal.publish(fullResync ? null : new Set(data.touchedWorktrees))
        data.touchedWorktrees.clear()
      }
    }
    return { changed: true, commit }
  }
}
