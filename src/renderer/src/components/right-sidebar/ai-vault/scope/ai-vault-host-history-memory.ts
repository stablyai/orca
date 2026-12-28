import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  canonicalExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import type { AiVaultSessionLimit } from '@/lib/agent-session/history/ai-vault-session-limit'

export type AiVaultHostMenuSessionRef = Pick<AiVaultSession, 'id' | 'executionHostId'>

export type AiVaultAuthoritativeScan = Pick<
  AiVaultListResult,
  'issues' | 'scannedAt' | 'cancelled' | 'wslReaderPreparing' | 'hiddenRowCount'
> & {
  sessions: readonly AiVaultHostMenuSessionRef[]
}

export type AiVaultHostHistoryScanSnapshot = {
  sessions: readonly AiVaultHostMenuSessionRef[]
  hostWide: boolean
  authoritativeScan: AiVaultAuthoritativeScan | null
  loadedSessionLimit: AiVaultSessionLimit | null
}

type SyncHostsWithHistoryArgs = AiVaultHostHistoryScanSnapshot & {
  executionHostScope: ExecutionHostScope
}

export type AiVaultHostMenuDeleteContext = Omit<SyncHostsWithHistoryArgs, 'sessions'> & {
  observationSeq: number
}

type RecordDeletedSessionArgs = AiVaultHostMenuDeleteContext & {
  deletedSession: AiVaultHostMenuSessionRef
}

const MAX_TRACKED_DELETED_SESSION_IDS = 64
// One past the deleted-ID cap so overflow proves at least one undeleted session was observed.
const MAX_TRACKED_OBSERVED_SESSIONS_PER_HOST = MAX_TRACKED_DELETED_SESSION_IDS + 1

type HostObservation = {
  sessionSeq: Map<string, number>
  overflowSeq: number
}

function recordLiveHostSession(
  observationsByHost: Map<ExecutionHostId, HostObservation>,
  hostId: ExecutionHostId,
  sessionId: string,
  seq: number
): void {
  let observation = observationsByHost.get(hostId)
  if (!observation) {
    observation = { sessionSeq: new Map(), overflowSeq: 0 }
    observationsByHost.set(hostId, observation)
  }
  if (
    observation.sessionSeq.has(sessionId) ||
    observation.sessionSeq.size < MAX_TRACKED_OBSERVED_SESSIONS_PER_HOST
  ) {
    observation.sessionSeq.set(sessionId, seq)
    return
  }
  observation.overflowSeq = seq
}

function hasNewerLiveHostObservation(
  observation: HostObservation | undefined,
  capturedObservationSeq: number,
  deletedSessionIds: ReadonlySet<string>
): boolean {
  if (!observation) {
    return false
  }
  if (observation.overflowSeq > capturedObservationSeq) {
    return true
  }
  for (const [sessionId, seq] of observation.sessionSeq) {
    if (seq > capturedObservationSeq && !deletedSessionIds.has(sessionId)) {
      return true
    }
  }
  return false
}

function isCompleteAuthoritativeHostWideScan(
  scan: AiVaultAuthoritativeScan | null,
  loadedSessionLimit: AiVaultSessionLimit | null
): scan is AiVaultAuthoritativeScan {
  if (
    scan === null ||
    scan.cancelled === true ||
    scan.scannedAt === '' ||
    scan.wslReaderPreparing === true ||
    scan.issues.some((issue) => issue.kind !== 'notice')
  ) {
    return false
  }
  if (loadedSessionLimit === 'unlimited') {
    return true
  }
  const totalLoaded = scan.sessions.length + (scan.hiddenRowCount ?? 0)
  return typeof loadedSessionLimit === 'number' && totalLoaded < loadedSessionLimit
}

/**
 * Reconcile remembered hosts with observed sessions and authoritative host-wide scans.
 * Only a clean, untruncated host-wide scan for a specific host can evict that host;
 * workspace/project filters, host switches, or degraded scans keep remembered hosts intact.
 */
export function reconcileHostsWithHistory(
  known: ReadonlySet<ExecutionHostId>,
  args: SyncHostsWithHistoryArgs & { deletedSessionIds?: ReadonlySet<string> }
): ReadonlySet<ExecutionHostId> {
  let next: Set<ExecutionHostId> | null = null
  const ensureMutable = (): Set<ExecutionHostId> => {
    next ??= new Set(known)
    return next
  }

  for (const session of args.sessions) {
    if (args.deletedSessionIds?.has(session.id)) {
      continue
    }
    const hostId = canonicalExecutionHostId(session.executionHostId)
    if (!hostId || (next ?? known).has(hostId)) {
      continue
    }
    ensureMutable().add(hostId)
  }

  const targetHostId = canonicalExecutionHostId(args.executionHostScope)
  if (
    targetHostId &&
    args.hostWide &&
    isCompleteAuthoritativeHostWideScan(args.authoritativeScan, args.loadedSessionLimit) &&
    (next ?? known).has(targetHostId)
  ) {
    const hasLiveTargetSession = args.authoritativeScan.sessions.some(
      (session) =>
        !args.deletedSessionIds?.has(session.id) &&
        canonicalExecutionHostId(session.executionHostId) === targetHostId
    )
    if (!hasLiveTargetSession) {
      ensureMutable().delete(targetHostId)
    }
  }

  return next ?? known
}

/**
 * Drop a remembered host immediately when the user deletes its last remaining session
 * in an authoritative, untruncated host-wide view (even before the follow-up rescan settles).
 */
export function forgetHostAfterSessionDelete(
  known: ReadonlySet<ExecutionHostId>,
  args: Omit<AiVaultHostMenuDeleteContext, 'observationSeq'> & {
    deletedSession: AiVaultHostMenuSessionRef
    deletedSessionIds?: ReadonlySet<string>
    hasNewerHostObservation?: boolean
  }
): ReadonlySet<ExecutionHostId> {
  const deletedHostId = canonicalExecutionHostId(args.deletedSession.executionHostId)
  if (
    !deletedHostId ||
    !known.has(deletedHostId) ||
    args.hasNewerHostObservation === true ||
    !args.hostWide ||
    !isCompleteAuthoritativeHostWideScan(args.authoritativeScan, args.loadedSessionLimit)
  ) {
    return known
  }
  const scopeMatchesDeletedHost =
    canonicalExecutionHostId(args.executionHostScope) === deletedHostId ||
    args.executionHostScope === ALL_EXECUTION_HOSTS_SCOPE
  if (!scopeMatchesDeletedHost) {
    return known
  }
  const hasRemainingSession = args.authoritativeScan.sessions.some(
    (session) =>
      session.id !== args.deletedSession.id &&
      !args.deletedSessionIds?.has(session.id) &&
      canonicalExecutionHostId(session.executionHostId) === deletedHostId
  )
  if (hasRemainingSession) {
    return known
  }
  const next = new Set(known)
  next.delete(deletedHostId)
  return next
}

type HostHistorySnapshot = {
  hosts: ReadonlySet<ExecutionHostId>
  deletedSessionIds: ReadonlySet<string>
}

function addBoundedDeletedSessionId(
  current: ReadonlySet<string>,
  sessionId: string
): ReadonlySet<string> {
  if (current.has(sessionId)) {
    return current
  }
  const next = new Set(current)
  next.add(sessionId)
  while (next.size > MAX_TRACKED_DELETED_SESSION_IDS) {
    const oldest = next.values().next().value
    if (oldest === undefined) {
      break
    }
    next.delete(oldest)
  }
  return next
}

function recordObservedHostSessions(
  observationsByHost: Map<ExecutionHostId, HostObservation>,
  args: SyncHostsWithHistoryArgs,
  deletedSessionIds: ReadonlySet<string>,
  seq: number
): void {
  const targetHostId = canonicalExecutionHostId(args.executionHostScope)
  const authoritativeTargetScan =
    targetHostId !== null &&
    args.hostWide &&
    isCompleteAuthoritativeHostWideScan(args.authoritativeScan, args.loadedSessionLimit)
      ? args.authoritativeScan
      : null
  if (targetHostId !== null && authoritativeTargetScan !== null) {
    observationsByHost.delete(targetHostId)
    for (const session of authoritativeTargetScan.sessions) {
      if (
        !deletedSessionIds.has(session.id) &&
        canonicalExecutionHostId(session.executionHostId) === targetHostId
      ) {
        recordLiveHostSession(observationsByHost, targetHostId, session.id, seq)
      }
    }
  }
  for (const session of args.sessions) {
    if (deletedSessionIds.has(session.id)) {
      continue
    }
    const hostId = canonicalExecutionHostId(session.executionHostId)
    if (hostId && (authoritativeTargetScan === null || hostId !== targetHostId)) {
      recordLiveHostSession(observationsByHost, hostId, session.id, seq)
    }
  }
}

export function createHostHistoryStore() {
  let snapshot: HostHistorySnapshot = { hosts: new Set(), deletedSessionIds: new Set() }
  let observationSeq = 0
  const observationsByHost = new Map<ExecutionHostId, HostObservation>()
  const listeners = new Set<() => void>()

  const set = (next: HostHistorySnapshot): void => {
    if (next.hosts === snapshot.hosts && next.deletedSessionIds === snapshot.deletedSessionIds) {
      return
    }
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }

  return {
    getSnapshot: () => snapshot,
    getObservationSeq: () => observationSeq,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    syncHostsWithHistory: (args: SyncHostsWithHistoryArgs): number => {
      observationSeq += 1
      recordObservedHostSessions(
        observationsByHost,
        args,
        snapshot.deletedSessionIds,
        observationSeq
      )
      const nextHosts = reconcileHostsWithHistory(snapshot.hosts, {
        ...args,
        deletedSessionIds: snapshot.deletedSessionIds
      })
      if (nextHosts !== snapshot.hosts) {
        set({ ...snapshot, hosts: nextHosts })
      }
      return observationSeq
    },
    recordDeletedSession: (args: RecordDeletedSessionArgs): void => {
      const deletedSessionIds = addBoundedDeletedSessionId(
        snapshot.deletedSessionIds,
        args.deletedSession.id
      )
      const deletedHostId = canonicalExecutionHostId(args.deletedSession.executionHostId)
      const hasNewerHostObservation =
        deletedHostId !== null &&
        hasNewerLiveHostObservation(
          observationsByHost.get(deletedHostId),
          args.observationSeq,
          deletedSessionIds
        )
      const hosts = forgetHostAfterSessionDelete(snapshot.hosts, {
        ...args,
        deletedSessionIds,
        hasNewerHostObservation
      })
      if (deletedHostId !== null && !hosts.has(deletedHostId)) {
        observationsByHost.delete(deletedHostId)
      }
      set({ hosts, deletedSessionIds })
    }
  }
}

// Remember hosts that listed sessions across host-filter switches within this renderer session.
export const hostHistoryStore = createHostHistoryStore()

export const syncHostsWithHistory = (args: SyncHostsWithHistoryArgs): number =>
  hostHistoryStore.syncHostsWithHistory(args)

export const recordDeletedSessionForHostMenu = (args: RecordDeletedSessionArgs): void => {
  hostHistoryStore.recordDeletedSession(args)
}
