import { useAppStore } from '@/store'
import {
  replaceTabBuckets,
  replaceRecordEntries
} from '@/store/record-transitions/keyed-record-transitions'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  BASE_NOW,
  makeRepo,
  makeStatusEntry,
  makeTerminalTab,
  makeWorktree,
  paneKeyForTab
} from './activity-thread-projection.test-fixture'

const worktreeId = 'fleet::/wt'

function prepareFleet(
  count: number,
  overrides: (i: number) => Partial<AgentStatusEntry> = () => ({}),
  read = true
) {
  const repo = makeRepo('fleet', 'Fleet', LOCAL_EXECUTION_HOST_ID)
  const wt = makeWorktree(worktreeId, repo.id, 'main', { hostId: LOCAL_EXECUTION_HOST_ID })
  const tabs = Array.from({ length: count }, (_, i) => makeTerminalTab(`f-${i}`, wt.id, 'shell'))
  const keys = tabs.map((tab) => paneKeyForTab(tab.id))
  const entries = keys.map((key, i): [string, AgentStatusEntry] => [
    key,
    makeStatusEntry(key, {
      worktreeId: wt.id,
      tabId: tabs[i].id,
      state: 'done',
      stateStartedAt: BASE_NOW - 100 - i,
      ...overrides(i)
    })
  ])
  return {
    keys,
    entries,
    state: {
      repos: [repo],
      worktreesByRepo: { [repo.id]: [wt] },
      tabsByWorktree: { [wt.id]: tabs },
      acknowledgedAgentsByPaneKey: read
        ? Object.fromEntries(keys.map((key) => [key, BASE_NOW]))
        : {}
    }
  }
}

export function seedFleet(
  count: number,
  overrides?: (i: number) => Partial<AgentStatusEntry>,
  read = true
): string[] {
  const { keys, entries, state } = prepareFleet(count, overrides, read)
  useAppStore.setState({ ...state, agentStatusByPaneKey: acceptedAgentStatuses(entries) })
  return keys
}

export function updatePane(key: string, changes: Partial<AgentStatusEntry>): void {
  useAppStore.setState(({ agentStatusByPaneKey: statuses }) => ({
    agentStatusByPaneKey: statuses.replace([[key, { ...statuses.get(key)!, ...changes }]])
  }))
}

export function fleetLayout(): TerminalLayoutSnapshot {
  const leafId = '00000000-0000-4000-8000-000000000001'
  return { root: { type: 'leaf', leafId }, activeLeafId: leafId, expandedLeafId: null }
}

function unifiedTerminal(id: string) {
  return makeUnifiedTab({
    id: `u-${id}`,
    entityId: id,
    worktreeId,
    groupId: 'g',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
}

// Placed active rows survive the store's 500-row eviction policy so an add changes only one pane.
export function seedPlacedFleet(size: number) {
  const { entries, state } = prepareFleet(size, () => ({ state: 'working' }))
  const tabs = state.tabsByWorktree[worktreeId]
  const draft = useAppStore.getState().agentStatusByPaneKey.replace(entries)
  const pending = draft.replacementCount
  useAppStore.setState({
    ...state,
    agentStatusByPaneKey: draft,
    worktreeCardProperties: [],
    unifiedTabsByWorktree: { [worktreeId]: tabs.map((t) => unifiedTerminal(t.id)) },
    terminalLayoutsByTabId: Object.fromEntries(tabs.map((t) => [t.id, fleetLayout()])),
    ptyIdsByTabId: Object.fromEntries(tabs.map((t) => [t.id, [`pty-${t.id}`]]))
  })
  return pending
}

export function toggleFleetTab(added: boolean, addressed: boolean): void {
  const id = 'added'
  useAppStore.setState((s) => {
    const tabs = s.tabsByWorktree[worktreeId]
    const next = added
      ? [...tabs, makeTerminalTab(id, worktreeId, 'shell')]
      : tabs.filter((t) => t.id !== id)
    const current = s.unifiedTabsByWorktree[worktreeId]
    const unified = added
      ? [...current, unifiedTerminal(id)]
      : current.filter((t) => t.entityId !== id)
    const ptys = { ...s.ptyIdsByTabId }
    if (added) {
      ptys[id] = ['pty-added']
    } else {
      delete ptys[id]
    }
    return {
      tabsByWorktree: addressed
        ? replaceTabBuckets(s.tabsByWorktree, [[worktreeId, next]])
        : { [worktreeId]: next },
      unifiedTabsByWorktree: addressed
        ? replaceTabBuckets(s.unifiedTabsByWorktree, [[worktreeId, unified]])
        : { [worktreeId]: unified },
      ptyIdsByTabId: addressed
        ? replaceRecordEntries(s.ptyIdsByTabId, [[id, ptys[id] ?? null]])
        : ptys,
      terminalLayoutsByTabId: replaceRecordEntries(s.terminalLayoutsByTabId, [
        [id, added ? fleetLayout() : null]
      ])
    }
  })
}
