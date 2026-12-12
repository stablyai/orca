import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import {
  type AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  sessionTabIdOf
} from './accepted-agent-status-session-tab-index'

export const EMPTY_AGENT_STATUS_REFRESHES: readonly string[] = []
export const NOOP_STATUS_COMMIT = (): void => {}
const ALWAYS_FRESH = (): boolean => true
const STALE_STATUS_COMMIT = Symbol('stale-agent-status-commit')

export type AcceptedAgentStatusOwnerHead = {
  titleRevision: number
  sessionRevision: number
  commitSeq: number
}

export type AcceptedAgentStatusInternalState = {
  readonly id: number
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
const directFreshnessChecks = new WeakMap<object, () => boolean>()
const trustedFreshnessTokens = new WeakMap<object, () => boolean>()
const FRESHNESS_TOKEN = Symbol('agent-status-freshness')
let nextInternalId = 0
const stagePrepareCommitsStack: Set<() => void>[] = []
const commitGuardStack: {
  readonly ownerRows: Map<string, AgentStatusEntry> | null
  readonly maxInternalId: number
  readonly stagedCommits: ReadonlySet<() => void>
  readonly isRootFresh: () => boolean
  readonly commitProjection: () => void
  didCommitProjection: boolean
  rejectedStale: boolean
  committedSeq: number | null
}[] = []

export function capturePreparedDraftCommits<T>(run: () => T): {
  result: T
  maxInternalId: number
  stagedCommits: Set<() => void>
} {
  const maxInternalId = nextInternalId
  const stagedCommits = new Set<() => void>()
  stagePrepareCommitsStack.push(stagedCommits)
  let result: T
  try {
    result = run()
  } finally {
    stagePrepareCommitsStack.pop()
  }
  return { result, maxInternalId, stagedCommits }
}

export function attachIteratorFreshness(iterator: object, isFresh: () => boolean): void {
  const token = {}
  directFreshnessChecks.set(iterator, isFresh)
  trustedFreshnessTokens.set(token, isFresh)
  Object.defineProperty(iterator, FRESHNESS_TOKEN, { get: () => token, configurable: true })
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
  const direct = directFreshnessChecks.get(iterator)
  if (direct) {
    return direct
  }
  // Tolerate strict foreign iterator Proxies that reject unknown symbol lookups.
  let token: unknown
  try {
    token = Reflect.get(iterator, FRESHNESS_TOKEN)
  } catch {
    return null
  }
  return typeof token === 'object' && token !== null
    ? (trustedFreshnessTokens.get(token) ?? null)
    : null
}

export function getDirectCommitFreshness(commit: () => void): () => boolean {
  if (commit === NOOP_STATUS_COMMIT) {
    return ALWAYS_FRESH
  }
  return directFreshnessChecks.get(commit) ?? ALWAYS_FRESH
}

/** Runs projection before status mutations inside the pre-mutation freshness guard; returns the committed owner sequence number, or null to retry staging. */
export function runCheckedStatusCommit(args: {
  ownerRows: Map<string, AgentStatusEntry> | null
  maxInternalId: number
  stagedCommits: ReadonlySet<() => void>
  baseCommitSeq: number
  commitStatuses: () => void
  commitProjection: () => void
  isRootFresh: () => boolean
}): number | null {
  const guard: (typeof commitGuardStack)[number] = {
    ...args,
    didCommitProjection: false,
    rejectedStale: false,
    committedSeq: null
  }
  commitGuardStack.push(guard)
  try {
    args.commitStatuses()
  } catch (error) {
    if (error === STALE_STATUS_COMMIT) {
      return null
    }
    throw error
  } finally {
    commitGuardStack.pop()
  }
  if (guard.rejectedStale) {
    return null
  }
  if (!guard.didCommitProjection) {
    if (!args.isRootFresh()) {
      return null
    }
    args.commitProjection()
  }
  return guard.committedSeq ?? args.baseCommitSeq
}

export function createAcceptedAgentStatusInternalState(
  count: number,
  sessionTabCursor: number
): AcceptedAgentStatusInternalState {
  return {
    id: ++nextInternalId,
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
  const preparedOwnerCommitSeq = ownerHead.commitSeq
  const changedSessionTabs = revisionDelta.changedTabs
  const commit = (): void => {
    const activeGuard = commitGuardStack.at(-1)
    const guarded =
      activeGuard !== undefined &&
      (activeGuard.ownerRows === null || activeGuard.ownerRows === rows) &&
      internal.id <= activeGuard.maxInternalId &&
      activeGuard.stagedCommits.has(commit)
    if (guarded) {
      if (
        internal.draftVersion !== preparedVersion ||
        ownerHead.commitSeq !== preparedOwnerCommitSeq ||
        !activeGuard.isRootFresh()
      ) {
        activeGuard.rejectedStale = true
        throw STALE_STATUS_COMMIT
      }
      if (!activeGuard.didCommitProjection) {
        activeGuard.commitProjection()
        activeGuard.didCommitProjection = true
      }
    }
    for (let i = 0; i < operations.length; i += 1) {
      const [key, value] = operations[i]
      sessionTabIndex.applyOperation(key, value, opTabIds[i], !shouldApplyTab[i])
      if (value === null) {
        rows.delete(key)
      } else {
        rows.set(key, value)
      }
    }
    // Apply any late operations appended by a wrapped projection callback so no draft mutations are silently discarded.
    for (let i = operations.length; i < internal.operations.length; i += 1) {
      const [key, value] = internal.operations[i]
      sessionTabIndex.applyOperation(key, value)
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
    if (guarded) {
      activeGuard.committedSeq = internal.commitSeq
    }
    if (changedSessionTabs?.size) {
      sessionTabIndex.journal.publish(changedSessionTabs)
    }
    internal.sessionTabCursor = sessionTabIndex.journal.cursor()
    internal.pending = null
    internal.operations = internal.operations.length > 0 ? [] : internal.operations
    internal.moved.clear()
    internal.refreshes = EMPTY_AGENT_STATUS_REFRESHES
  }
  stagePrepareCommitsStack.at(-1)?.add(commit)
  directFreshnessChecks.set(commit, () => internal.draftVersion === preparedVersion)
  return commit
}
