import type { AppState } from '../../../types'
import {
  orchestrationForStatusRows,
  remoteRowContextsFor
} from '@/runtime/agent-orchestration/remote-row-orchestration'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { parseAgentStatusPaneIdentity } from '../../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import { buildTitleDerivedAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-title-derived-agent-rows'
import { AgentStatusStoreDraftTable } from '../../../../../../shared/agent-status/store/agent-status-store-table'
import { migrationUnsupportedToAgentStatusEntry } from '../../../../../../shared/agent-status/presentation/migration-unsupported-agent-entry'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import { stageChatTabTopology } from './agent-status-projection-chat-tabs'
import {
  EMPTY_STRING_SET,
  changedRecordKeys,
  changedRemoteRowKeys
} from './agent-status-projection-key-diff'
import { stageTerminalTabTopology } from './agent-status-projection-terminal-tabs'

const SEAM_AGENT_PRESENTATION_FIELDS = [
  'runtimePaneTitlesByTabId',
  'ptyIdsByTabId',
  'terminalLayoutsByTabId'
] as const

/** Rows a status write re-placed among the accepted ones. */
function movedStatusKeys(statuses: AppState['agentStatusByPaneKey']): ReadonlySet<string> {
  if (statuses.replacementCount === 0) {
    return EMPTY_STRING_SET
  }
  const moved = new Set<string>()
  for (const key of statuses.stagedKeys()) {
    if (statuses.wasMoved(key)) {
      moved.add(key)
    }
  }
  return moved
}

/** Panes whose agent is too old to report status, by pane key; null retires the row it had. */
function stageUnsupportedRows(
  rowsByPtyId: AppState['migrationUnsupportedByPtyId'],
  previousByPtyId: AppState['migrationUnsupportedByPtyId'] | undefined
): Map<string, AgentStatusEntry | null> {
  const nextUnsupported = new Map<string, AgentStatusEntry | null>()
  for (const ptyId of changedRecordKeys(rowsByPtyId, previousByPtyId)) {
    const retiredKey = previousByPtyId?.[ptyId]?.paneKey
    if (retiredKey) {
      nextUnsupported.set(retiredKey, null)
    }
    const current = rowsByPtyId[ptyId]
    const row = current ? migrationUnsupportedToAgentStatusEntry(current) : null
    if (row) {
      nextUnsupported.set(row.paneKey, row)
    }
  }
  return nextUnsupported
}

export function stageProjectionTopology(
  data: AgentStatusProjectionState,
  state: AppState,
  changes: readonly AgentStatusChange[],
  refreshKeys: readonly string[]
) {
  const previous = data.inputs
  const changedTabs = new Set<string>()
  const bindingTabs = new Set<string>()
  const acceptedKeys = new Set<string>()
  const changedKeys = new Set<string>()
  for (let i = 0; i < changes.length; i += 1) {
    const paneKey = changes[i].paneKey
    acceptedKeys.add(paneKey)
    changedKeys.add(paneKey)
  }
  for (let i = 0; i < refreshKeys.length; i += 1) {
    changedKeys.add(refreshKeys[i])
  }
  const nextTabs = new Map<string, TerminalTab | null>()
  const nextTabOwners = new Map<string, string | null>()
  if (state.tabsByWorktree !== previous?.tabsByWorktree) {
    stageTerminalTabTopology(state.tabsByWorktree, previous?.tabsByWorktree, {
      nextTabs,
      nextTabOwners,
      changedTabs,
      bindingTabs
    })
  }
  const represented = new AgentStatusStoreDraftTable(data.represented)
  if (state.unifiedTabsByWorktree !== previous?.unifiedTabsByWorktree) {
    stageChatTabTopology(state.unifiedTabsByWorktree, previous?.unifiedTabsByWorktree, {
      represented,
      nextTabOwners,
      changedTabs,
      changedKeys
    })
  }
  for (const field of SEAM_AGENT_PRESENTATION_FIELDS) {
    for (const tabId of changedRecordKeys(state[field], previous?.[field])) {
      changedTabs.add(tabId)
      if (field !== 'runtimePaneTitlesByTabId') {
        bindingTabs.add(tabId)
      }
    }
  }
  const markRowAndTabChanged = (key: string): void => {
    changedKeys.add(key)
    const identity = parseAgentStatusPaneIdentity(key, represented.get(key))
    if (identity) {
      changedTabs.add(identity.tabId)
    }
  }
  for (const field of [
    'paneForegroundAgentByPaneKey',
    'runtimeAgentOrchestrationByPaneKey'
  ] as const) {
    changedRecordKeys(state[field], previous?.[field]).forEach(markRowAndTabChanged)
  }
  // Rows whose remote context changed re-place, as the local map's keys do.
  const remoteRows = remoteRowContextsFor(state)
  changedRemoteRowKeys(data.remoteRows, remoteRows).forEach(markRowAndTabChanged)
  const nextUnsupported = stageUnsupportedRows(
    state.migrationUnsupportedByPtyId,
    previous?.migrationUnsupportedByPtyId
  )
  for (const key of nextUnsupported.keys()) {
    changedKeys.add(key)
  }
  const now = Date.now()
  const nextFallback = new Map<string, DashboardAgentRow | null>()
  const nextFallbackTabs = new Map<string, Set<string>>()
  for (const tabId of changedTabs) {
    for (const key of data.acceptedByTab.get(tabId) ?? []) {
      changedKeys.add(key)
    }
    for (const key of data.fallbackByTab.get(tabId) ?? []) {
      nextFallback.set(key, null)
      changedKeys.add(key)
    }
    const tab = nextTabs.has(tabId) ? nextTabs.get(tabId) : data.tabs.get(tabId)
    const keys = new Set<string>()
    nextFallbackTabs.set(tabId, keys)
    if (!tab) {
      continue
    }
    for (const row of buildTitleDerivedAgentRows({
      tabs: [tab],
      runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
      ptyIdsByTabId: state.ptyIdsByTabId,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId,
      paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey,
      runtimeAgentOrchestrationByPaneKey: orchestrationForStatusRows(state),
      now,
      seenPaneKeys: new Set()
    })) {
      nextFallback.set(row.paneKey, row)
      keys.add(row.paneKey)
      changedKeys.add(row.paneKey)
    }
  }
  if (!previous) {
    for (const key of state.agentStatusByPaneKey.keys()) {
      changedKeys.add(key)
    }
  }
  const ownerOf = (tabId: string): string | undefined =>
    nextTabOwners.has(tabId)
      ? (nextTabOwners.get(tabId) ?? undefined)
      : data.tabWorktrees.get(tabId)
  const sourceEntry = (key: string) =>
    state.agentStatusByPaneKey.get(key) ??
    (nextUnsupported.has(key) ? nextUnsupported.get(key) : data.unsupportedRows.get(key))
  return {
    previous,
    remoteRows,
    moved: movedStatusKeys(state.agentStatusByPaneKey),
    changedTabs,
    bindingTabs,
    acceptedKeys,
    changedKeys,
    nextTabs,
    nextTabOwners,
    represented,
    nextUnsupported,
    now,
    nextFallback,
    nextFallbackTabs,
    ownerOf,
    sourceEntry
  }
}
export type ProjectionTopology = ReturnType<typeof stageProjectionTopology>
