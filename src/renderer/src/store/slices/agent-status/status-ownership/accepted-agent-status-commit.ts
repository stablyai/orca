import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import {
  type AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  sessionTabIdOf
} from './accepted-agent-status-session-tab-index'

export const EMPTY_AGENT_STATUS_REFRESHES: readonly string[] = []
export const UNWRAP_STATUS_HANDLE = Symbol('unwrapAcceptedAgentStatuses')

let unwrappedStatusHandle: unknown = null

export function recordUnwrappedStatusHandle(handle: unknown): void {
  unwrappedStatusHandle = handle
}

/** Unwraps a forwarding Proxy to its genuine instance via an unforgeable private-symbol side channel. */
export function unwrapAcceptedAgentStatuses<T extends object>(
  value: T,
  isReal: (candidate: unknown) => candidate is T
): T | null {
  if (isReal(value)) {
    return value
  }
  if (value === null || typeof value !== 'object') {
    return null
  }
  const previous = unwrappedStatusHandle
  unwrappedStatusHandle = null
  let found: T | null = null
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: probing internal unwrap symbol on caller-provided status handle.
    const probe = (value as unknown as Record<symbol, unknown>)[UNWRAP_STATUS_HANDLE]
    if (typeof probe === 'function') {
      Reflect.apply(probe, value, [])
      found = isReal(unwrappedStatusHandle) ? unwrappedStatusHandle : null
    }
  } catch {
    found = null
  } finally {
    unwrappedStatusHandle = previous
  }
  return found
}

export type AcceptedAgentStatusOwnerHead = {
  titleRevision: number
  sessionRevision: number
  commitSeq: number
}

export type AcceptedAgentStatusInternalState = {
  titleRevision: number
  sessionRevision: number
  commitSeq: number
  draftVersion: number
  sessionTabCursor: number
  pending: Map<string, AgentStatusEntry | null> | null
  operations: (readonly [string, AgentStatusEntry | null])[]
  moved: Set<string>
  refreshes: readonly string[]
  count: number
}

export function createAcceptedAgentStatusInternalState(
  count: number,
  sessionTabCursor: number
): AcceptedAgentStatusInternalState {
  return {
    titleRevision: 0,
    sessionRevision: 0,
    commitSeq: 0,
    draftVersion: 0,
    sessionTabCursor,
    pending: null,
    operations: [],
    moved: new Set(),
    refreshes: EMPTY_AGENT_STATUS_REFRESHES,
    count
  }
}

export function initDraftInternalState(
  dst: AcceptedAgentStatusInternalState,
  src: AcceptedAgentStatusInternalState
): void {
  dst.titleRevision = src.titleRevision
  dst.sessionRevision = src.sessionRevision
  dst.commitSeq = src.commitSeq
  dst.sessionTabCursor = src.sessionTabCursor
  dst.pending = new Map()
}

/** Pre-materializes session facts and revisions during staging so the returned commit closure is strictly getter-free. */
export function prepareAcceptedAgentStatusCommit(args: {
  internal: AcceptedAgentStatusInternalState
  rows: Map<string, AgentStatusEntry>
  sessionTabIndex: AcceptedAgentStatusSessionTabIndex
  ownerHead: AcceptedAgentStatusOwnerHead
  changes: readonly AgentStatusChange[]
  baseTitleRev: number
  baseSessionRev: number
}): () => void {
  const { internal, rows, sessionTabIndex, ownerHead, changes, baseTitleRev, baseSessionRev } = args
  // Copy into independent internal tuples so caller mutations to external tuples cannot affect finalization.
  const operations = internal.operations.map(([key, value]) => [key, value] as const)
  const opTabIds = operations.map(([, v]) => (v?.providerSession?.id ? sessionTabIdOf(v) : null))
  const revisionDelta =
    changes.length > 0
      ? collectSessionRevisionChanges(changes, internal.moved)
      : { titleChanged: false, sessionChanged: false, changedTabs: null }
  const titleRevision =
    Math.max(internal.titleRevision, ownerHead.titleRevision, baseTitleRev) +
    Number(revisionDelta.titleChanged)
  const sessionRevision =
    Math.max(internal.sessionRevision, ownerHead.sessionRevision, baseSessionRev) +
    Number(revisionDelta.sessionChanged)
  const changedSessionTabs = revisionDelta.changedTabs
  return () => {
    for (let i = 0; i < operations.length; i += 1) {
      const [key, value] = operations[i]
      sessionTabIndex.applyOperation(key, value, opTabIds[i])
      if (value === null) {
        rows.delete(key)
      } else {
        rows.set(key, value)
      }
    }
    internal.titleRevision = titleRevision
    internal.sessionRevision = sessionRevision
    ownerHead.titleRevision = titleRevision
    ownerHead.sessionRevision = sessionRevision
    internal.commitSeq = ++ownerHead.commitSeq
    if (changedSessionTabs?.size) {
      sessionTabIndex.journal.publish(changedSessionTabs)
    }
    internal.sessionTabCursor = sessionTabIndex.journal.cursor()
    internal.pending = null
    internal.operations = internal.operations.length > 0 ? [] : internal.operations
    internal.moved.clear()
    internal.refreshes = EMPTY_AGENT_STATUS_REFRESHES
  }
}
