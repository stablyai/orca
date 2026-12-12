import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AcceptedAgentStatusSessionTabIndex } from './accepted-agent-status-session-tab-index'
import {
  attachFreshness,
  getRegisteredStatusHandle,
  recordStatusChangesRead,
  type AcceptedAgentStatusInternalState
} from './accepted-agent-status-commit'

const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()

function* iterateStatusEntriesGen(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState
): MapIterator<[string, AgentStatusEntry]> {
  const { pending, moved } = internal
  for (const [key, value] of rows) {
    if (moved.has(key)) {
      continue
    }
    const next = pending?.has(key) ? pending.get(key) : value
    if (next) {
      yield [key, next]
    }
  }
  if (pending) {
    for (const [key, value] of pending) {
      if (value && (!rows.has(key) || moved.has(key))) {
        yield [key, value]
      }
    }
  }
}

export function iterateStatusEntries(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState
): MapIterator<[string, AgentStatusEntry]> {
  const version = internal.draftVersion
  const iterator = iterateStatusEntriesGen(rows, internal)
  attachFreshness(iterator, () => internal.draftVersion === version)
  return iterator
}

export function collectStatusChanges(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState
): AgentStatusChange[] {
  recordStatusChangesRead(internal)
  const { pending, moved } = internal
  if (!pending || pending.size === 0) {
    return EMPTY_CHANGES
  }
  const changes: AgentStatusChange[] = []
  for (const key of pending.keys()) {
    const previous = rows.get(key)
    const current = pending.get(key) ?? undefined
    if (previous !== current || moved.has(key)) {
      changes.push({ paneKey: key, previous, current })
    }
  }
  return changes
}

export function* iterateStatusKeysForTab(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState,
  projection: AgentStatusProjection,
  tabId: string
): IterableIterator<string> {
  const { pending } = internal
  const hasEntry = (key: string): boolean =>
    (pending?.has(key) ? (pending.get(key) ?? undefined) : rows.get(key)) !== undefined
  if (!pending || pending.size === 0) {
    for (const key of projection.tabKeys(tabId)) {
      if (rows.has(key)) {
        yield key
      }
    }
    return
  }
  const yielded = new Set<string>()
  for (const key of projection.tabKeys(tabId)) {
    if (hasEntry(key)) {
      yielded.add(key)
      yield key
    }
  }
  const prefix = `${tabId}:`
  for (const key of pending.keys()) {
    if (!yielded.has(key) && key.startsWith(prefix) && hasEntry(key)) {
      yield key
    }
  }
}

export function computeSessionTabChangesSince(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState,
  sessionTabIndex: AcceptedAgentStatusSessionTabIndex,
  previous: object
): ReadonlySet<string> | null {
  const prevReg = getRegisteredStatusHandle(previous)
  if (!prevReg || rows !== prevReg.rows) {
    return null
  }
  const prev = prevReg.internal
  if (internal.pending !== null || prev.pending !== null) {
    return null
  }
  if (
    internal.sessionRevision === prev.sessionRevision &&
    internal.sessionTabCursor === prev.sessionTabCursor
  ) {
    return EMPTY_TAB_CHANGES
  }
  return sessionTabIndex.journal.since(prev.sessionTabCursor)
}
