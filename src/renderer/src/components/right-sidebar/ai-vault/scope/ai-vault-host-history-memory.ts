import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  canonicalExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'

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

const MAX_TRACKED_DELETED_SESSION_IDS = 64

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
  args: {
    sessions: readonly AiVaultHostMenuSessionRef[]
    executionHostScope: ExecutionHostScope
    hostWide: boolean
    authoritativeScan: AiVaultAuthoritativeScan | null
    loadedSessionLimit: AiVaultSessionLimit | null
    deletedSessionIds?: ReadonlySet<string>
  }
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
  args: {
    deletedSession: AiVaultHostMenuSessionRef
    executionHostScope: ExecutionHostScope
    hostWide: boolean
    authoritativeScan: AiVaultAuthoritativeScan | null
    loadedSessionLimit: AiVaultSessionLimit | null
    deletedSessionIds?: ReadonlySet<string>
  }
): ReadonlySet<ExecutionHostId> {
  const deletedHostId = canonicalExecutionHostId(args.deletedSession.executionHostId)
  if (
    !deletedHostId ||
    !known.has(deletedHostId) ||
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

function createHostHistoryStore() {
  let snapshot: HostHistorySnapshot = {
    hosts: new Set(),
    deletedSessionIds: new Set()
  }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (next: HostHistorySnapshot) => {
      if (next.hosts === snapshot.hosts && next.deletedSessionIds === snapshot.deletedSessionIds) {
        return
      }
      snapshot = next
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

// Remember hosts that listed sessions across host-filter switches within this renderer session.
export const hostHistoryStore = createHostHistoryStore()

export function syncHostsWithHistory(args: {
  sessions: readonly AiVaultHostMenuSessionRef[]
  executionHostScope: ExecutionHostScope
  hostWide: boolean
  authoritativeScan: AiVaultAuthoritativeScan | null
  loadedSessionLimit: AiVaultSessionLimit | null
}): void {
  const current = hostHistoryStore.getSnapshot()
  const nextHosts = reconcileHostsWithHistory(current.hosts, {
    ...args,
    deletedSessionIds: current.deletedSessionIds
  })
  if (nextHosts !== current.hosts) {
    hostHistoryStore.set({ ...current, hosts: nextHosts })
  }
}

export function recordDeletedSessionForHostMenu(args: {
  deletedSession: AiVaultHostMenuSessionRef
  executionHostScope: ExecutionHostScope
  hostWide: boolean
  authoritativeScan: AiVaultAuthoritativeScan | null
  loadedSessionLimit: AiVaultSessionLimit | null
}): void {
  const current = hostHistoryStore.getSnapshot()
  const deletedSessionIds = addBoundedDeletedSessionId(
    current.deletedSessionIds,
    args.deletedSession.id
  )
  const hosts = forgetHostAfterSessionDelete(current.hosts, {
    ...args,
    deletedSessionIds
  })
  hostHistoryStore.set({ hosts, deletedSessionIds })
}
