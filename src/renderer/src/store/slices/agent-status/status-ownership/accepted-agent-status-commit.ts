import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusProjection } from '../projection/agent-status-projection'
import {
  type AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  sessionTabIdOf
} from './accepted-agent-status-session-tab-index'

export const EMPTY_AGENT_STATUS_REFRESHES: readonly string[] = []
export const NOOP_STATUS_COMMIT = (): void => {}
const ALWAYS_FRESH = (): boolean => true
const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()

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

type RegisteredStatusHandle = {
  readonly internal: AcceptedAgentStatusInternalState
  readonly rows: Map<string, AgentStatusEntry>
}

// Module-private registries for trusted O(1) internal access and lexical freshness checks (zero ambient capture stacks).
const registeredHandles = new WeakMap<object, RegisteredStatusHandle>()
const preparedCommitFreshness = new WeakMap<() => void, () => boolean>()
const iteratorDraftFreshness = new WeakMap<object, () => boolean>()
// Maps non-function token objects to lexical freshness closures so forwarding Proxies never .bind() or trip data-descriptor invariants.
const trustedFreshnessTokens = new WeakMap<object, () => boolean>()
const COMMIT_FRESHNESS = Symbol('agent-status-commit-freshness')
const ITERATOR_FRESHNESS = Symbol('agent-status-iterator-freshness')

function attachTrustedFreshness(target: object, key: symbol, isFresh: () => boolean): void {
  const token = {}
  trustedFreshnessTokens.set(token, isFresh)
  Object.defineProperty(target, key, { get: () => token, configurable: true })
}

function readTrustedFreshness(target: object, key: symbol): (() => boolean) | null {
  const token: unknown = Reflect.get(target, key)
  if (typeof token !== 'object' || token === null) {
    return null
  }
  return trustedFreshnessTokens.get(token) ?? null
}

export function registerAcceptedAgentStatusHandle(
  handle: object,
  internal: AcceptedAgentStatusInternalState,
  rows: Map<string, AgentStatusEntry>
): void {
  registeredHandles.set(handle, { internal, rows })
}

export function getRegisteredStatusHandle(handle: object): RegisteredStatusHandle | undefined {
  return registeredHandles.get(handle)
}

export function captureRegisteredDraftFreshness(handle: object): (() => boolean) | null {
  const registered = registeredHandles.get(handle)
  if (!registered) {
    return null
  }
  const { internal } = registered
  const version = internal.draftVersion
  return () => internal.draftVersion === version
}

export function getIteratorDraftFreshness(iterator: object): (() => boolean) | null {
  return iteratorDraftFreshness.get(iterator) ?? readTrustedFreshness(iterator, ITERATOR_FRESHNESS)
}

export function getPreparedCommitFreshness(commit: () => void): () => boolean {
  if (commit === NOOP_STATUS_COMMIT) {
    return ALWAYS_FRESH
  }
  return (
    preparedCommitFreshness.get(commit) ??
    readTrustedFreshness(commit, COMMIT_FRESHNESS) ??
    ALWAYS_FRESH
  )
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
  const isFresh = (): boolean => internal.draftVersion === version
  iteratorDraftFreshness.set(iterator, isFresh)
  attachTrustedFreshness(iterator, ITERATOR_FRESHNESS, isFresh)
  return iterator
}

export function collectStatusChanges(
  rows: Map<string, AgentStatusEntry>,
  internal: AcceptedAgentStatusInternalState
): AgentStatusChange[] {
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

/** Pre-materializes session facts and revisions during staging so the returned commit closure is strictly getter-free. */
export function prepareAcceptedAgentStatusCommit(args: {
  internal: AcceptedAgentStatusInternalState
  rows: Map<string, AgentStatusEntry>
  sessionTabIndex: AcceptedAgentStatusSessionTabIndex
  ownerHead: AcceptedAgentStatusOwnerHead
  preparedVersion: number
  changes: readonly AgentStatusChange[]
  currentTitleRev: number
  currentSessionRev: number
  baseTitleRev: number
  baseSessionRev: number
}): () => void {
  const {
    internal,
    rows,
    sessionTabIndex,
    ownerHead,
    preparedVersion,
    changes,
    currentTitleRev,
    currentSessionRev,
    baseTitleRev,
    baseSessionRev
  } = args
  // Copy into independent internal tuples so caller mutations to external tuples cannot affect finalization.
  const operations = internal.operations.map(([key, value]) => [key, value] as const)
  const lastOpIndexByKey = new Map<string, number>()
  for (let i = 0; i < operations.length; i += 1) {
    lastOpIndexByKey.set(operations[i][0], i)
  }
  // Only inspect surviving entries so superseded historical entries never trigger getters.
  const opTabIds = operations.map(([key, value], index) =>
    index === lastOpIndexByKey.get(key) && value?.providerSession?.id ? sessionTabIdOf(value) : null
  )
  const revisionDelta =
    changes.length > 0
      ? collectSessionRevisionChanges(changes, internal.moved)
      : { titleChanged: false, sessionChanged: false, changedTabs: null }
  const titleRevision =
    Math.max(currentTitleRev, ownerHead.titleRevision, baseTitleRev) +
    Number(revisionDelta.titleChanged)
  const sessionRevision =
    Math.max(currentSessionRev, ownerHead.sessionRevision, baseSessionRev) +
    Number(revisionDelta.sessionChanged)
  const changedSessionTabs = revisionDelta.changedTabs
  const commit = (): void => {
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
  const isFresh = (): boolean => internal.draftVersion === preparedVersion
  preparedCommitFreshness.set(commit, isFresh)
  attachTrustedFreshness(commit, COMMIT_FRESHNESS, isFresh)
  return commit
}
