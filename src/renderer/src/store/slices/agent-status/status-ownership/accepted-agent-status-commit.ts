import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AcceptedAgentStatuses } from './accepted-agent-statuses'
import {
  type AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  sessionTabIdOf
} from './accepted-agent-status-session-tab-index'

export const EMPTY_AGENT_STATUS_REFRESHES: readonly string[] = []
export const NOOP_STATUS_COMMIT = (): void => {}
const ALWAYS_FRESH = (): boolean => true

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

// Module-private registries for trusted O(1) internal access and lexical freshness checks.
const registeredHandles = new WeakMap<object, RegisteredStatusHandle>()
// Direct lookup by object/function identity plus non-function token lookup for Proxies (never .bind()-wrapped or frozen-data-descriptor-bound).
const directFreshnessChecks = new WeakMap<object, () => boolean>()
const trustedFreshnessTokens = new WeakMap<object, () => boolean>()
const FRESHNESS_TOKEN = Symbol('agent-status-freshness')
// Per-stage attempt maps (first-write wins per draft internal) used ONLY when a wrapper strips commit freshness tokens (e.g. .bind() or () => commit()).
const prepareAttemptStack: Map<AcceptedAgentStatusInternalState, number>[] = []
const changesCaptureStack: Set<AcceptedAgentStatusInternalState>[] = []

export function attachFreshness(target: object, isFresh: () => boolean): void {
  const token = {}
  directFreshnessChecks.set(target, isFresh)
  trustedFreshnessTokens.set(token, isFresh)
  Object.defineProperty(target, FRESHNESS_TOKEN, { get: () => token, configurable: true })
}

function readAttachedFreshness(target: object): (() => boolean) | null {
  const direct = directFreshnessChecks.get(target)
  if (direct) {
    return direct
  }
  const token: unknown = Reflect.get(target, FRESHNESS_TOKEN)
  return typeof token === 'object' && token !== null
    ? (trustedFreshnessTokens.get(token) ?? null)
    : null
}

export function recordStatusChangesRead(internal: AcceptedAgentStatusInternalState): void {
  changesCaptureStack.at(-1)?.add(internal)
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
  return readAttachedFreshness(iterator)
}

export function prepareAndCollectStatusChanges(
  statuses: AcceptedAgentStatuses,
  base: AcceptedAgentStatuses
): {
  preparedStatuses: () => void
  changes: AgentStatusChange[]
  isPreparedFresh: () => boolean
} {
  const preparedByInternal = new Map<AcceptedAgentStatusInternalState, number>()
  prepareAttemptStack.push(preparedByInternal)
  let preparedStatuses: () => void
  try {
    preparedStatuses = statuses.prepare(base)
  } finally {
    prepareAttemptStack.pop()
  }
  const changesInternals = new Set<AcceptedAgentStatusInternalState>()
  changesCaptureStack.push(changesInternals)
  let changes: AgentStatusChange[]
  try {
    changes = statuses.changes()
  } finally {
    changesCaptureStack.pop()
  }
  const direct =
    preparedStatuses === NOOP_STATUS_COMMIT ? ALWAYS_FRESH : readAttachedFreshness(preparedStatuses)
  if (direct) {
    return { preparedStatuses, changes, isPreparedFresh: direct }
  }
  const matched: [AcceptedAgentStatusInternalState, number][] = []
  for (const internal of changesInternals) {
    const version = preparedByInternal.get(internal)
    if (version !== undefined) {
      matched.push([internal, version])
    }
  }
  const checks = matched.length > 0 ? matched : Array.from(preparedByInternal.entries())
  const isPreparedFresh =
    checks.length === 0
      ? ALWAYS_FRESH
      : () => checks.every(([internal, version]) => internal.draftVersion === version)
  return { preparedStatuses, changes, isPreparedFresh }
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
  // Record earliest preparedVersion per draft internal in this stage attempt (first-write wins) before getters run.
  const activeAttempt = prepareAttemptStack.at(-1)
  if (activeAttempt && !activeAttempt.has(internal)) {
    activeAttempt.set(internal, preparedVersion)
  }
  // Copy into independent internal tuples so caller mutations to external tuples cannot affect finalization.
  const operations = internal.operations.map(([key, value]) => [key, value] as const)
  const lastOpIndexByKey = new Map<string, number>()
  const lastDeleteIndexByKey = new Map<string, number>()
  for (let i = 0; i < operations.length; i += 1) {
    const [key, value] = operations[i]
    lastOpIndexByKey.set(key, i)
    if (value === null) {
      lastDeleteIndexByKey.set(key, i)
    }
  }
  // Compute surviving tab IDs once from each key's final entry and apply at its first post-delete insert so tab order matches first insertion without reading superseded entries.
  const tabApplyIndexByKey = new Map<string, number>()
  const finalTabIdByKey = new Map<string, string | null>()
  for (let i = 0; i < operations.length; i += 1) {
    const [key, value] = operations[i]
    if (value === null || tabApplyIndexByKey.has(key)) {
      continue
    }
    const lastIdx = lastOpIndexByKey.get(key)!
    if (operations[lastIdx][1] !== null && i > (lastDeleteIndexByKey.get(key) ?? -1)) {
      tabApplyIndexByKey.set(key, i)
      const surviving = operations[lastIdx][1]!
      finalTabIdByKey.set(key, surviving.providerSession?.id ? sessionTabIdOf(surviving) : null)
    }
  }
  const shouldApplyTab = operations.map(([key], index) => tabApplyIndexByKey.get(key) === index)
  const opTabIds = operations.map(([key], index) =>
    shouldApplyTab[index] ? (finalTabIdByKey.get(key) ?? null) : null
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
      sessionTabIndex.applyOperation(key, value, opTabIds[i], !shouldApplyTab[i])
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
  attachFreshness(commit, () => internal.draftVersion === preparedVersion)
  return commit
}
