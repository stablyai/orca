import { useCallback } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { selectTabExecutionHostId, useFleetSwitchOn } from './use-host-run-location'

/** Tabs that run somewhere: terminals and chats (editors and browsers read this client's files). */
const RUNNING_CONTENT = new Set(['terminal', 'agent-session'])

/** "tabId=hostId" per running tab of the group, joined: a string, so the store compares by value. */
function computeGroupTabHosts(state: AppState, worktreeId: string, groupId: string): string {
  const parts: string[] = []
  let worktreeHost: ExecutionHostId | undefined
  for (const tab of state.unifiedTabsByWorktree[worktreeId] ?? []) {
    if (tab.groupId !== groupId || !RUNNING_CONTENT.has(tab.contentType)) {
      continue
    }
    const terminalTabId = tab.contentType === 'terminal' ? tab.entityId : null
    const own = tab.executionHostId || (terminalTabId && state.ptyIdsByTabId[terminalTabId]?.length)
    // Tabs without their own host or PTY share the worktree's host: resolve it once per group.
    const hostId = own
      ? selectTabExecutionHostId(state, worktreeId, {
          executionHostId: tab.executionHostId,
          terminalTabId
        })
      : (worktreeHost ??= selectTabExecutionHostId(state, worktreeId, {}))
    parts.push(`${tab.id}=${hostId}`)
  }
  return parts.join('\n')
}

// The strip chip and every tab chip of a group read the same answer: compute it once per store state.
const byState = new WeakMap<AppState, Map<string, string>>()

function selectGroupTabHosts(state: AppState, worktreeId: string, groupId: string): string {
  let cached = byState.get(state)
  if (!cached) {
    cached = new Map()
    byState.set(state, cached)
  }
  const key = `${worktreeId}\n${groupId}`
  let joined = cached.get(key)
  if (joined === undefined) {
    joined = computeGroupTabHosts(state, worktreeId, groupId)
    cached.set(key, joined)
  }
  return joined
}

export type GroupTabHosts = {
  /** The one host every running tab shares; null when there are none or they differ. */
  shared: ExecutionHostId | null
  /** Each running tab's host, set only when the group mixes hosts (each tab then carries a chip). */
  perTab: ReadonlyMap<string, ExecutionHostId> | null
}

const NONE: GroupTabHosts = { shared: null, perTab: null }

/** Where a tab group's terminals and chats run, resolved per tab; empty while the fleet is off. */
export function useGroupTabHosts(worktreeId: string, groupId: string): GroupTabHosts {
  const fleetOn = useFleetSwitchOn()
  const joined = useAppStore(
    useCallback(
      (s: AppState) => (fleetOn ? selectGroupTabHosts(s, worktreeId, groupId) : ''),
      [fleetOn, worktreeId, groupId]
    )
  )
  if (!joined) {
    return NONE
  }
  const byTab = new Map<string, ExecutionHostId>()
  for (const line of joined.split('\n')) {
    const at = line.indexOf('=')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written above from an ExecutionHostId.
    byTab.set(line.slice(0, at), line.slice(at + 1) as ExecutionHostId)
  }
  const distinct = new Set(byTab.values())
  return distinct.size === 1
    ? { shared: byTab.values().next().value ?? null, perTab: null }
    : { shared: null, perTab: byTab }
}
