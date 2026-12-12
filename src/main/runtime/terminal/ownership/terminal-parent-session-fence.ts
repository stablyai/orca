import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../shared/orchestration/orchestration-session-caller-codes'
import {
  canonicalOrcaSessionFromEdges,
  canonicalOrcaSessionId
} from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'

type LineageRecord = {
  readonly sessionId: string
  readonly conversationCommand?: {
    readonly command?: string
    readonly phase?: string
    readonly replacementSessionId?: string | null
  }
}
export type ParentSessionLineageStore = {
  listRecords: () => readonly LineageRecord[]
}
export type ParentSessionCloseLineageStore = ParentSessionLineageStore & {
  isSessionTabRetired?: (sessionId: string) => boolean
  isSessionInBackground?: (sessionId: string) => boolean
  getVisibleSessionTabIndex?: () => { present: boolean; sessionIds: string[] }
}

export type ParentSessionCloseFenceHandle = {
  /** Permanently bump close epochs once the session close/delete commits. */
  markClosed: () => void
  /** Release this overlapping close hold (idempotent). */
  release: () => void
}

function readClearedReplacementId(record: LineageRecord): string | null {
  return record.conversationCommand?.command === 'clear' &&
    record.conversationCommand.phase === 'committed'
    ? (record.conversationCommand.replacementSessionId ?? null)
    : null
}

const closeEpochBySessionId = new Map<string, number>()
const closingHoldCountBySessionId = new Map<string, number>()

/** Resolve a session ID to its `/clear` lineage root when a store is available. */
export function resolveCanonicalParentSessionRoot(
  sessionId: string,
  store: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): string {
  return store && isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId, store) : sessionId
}

/** Expand any session IDs to include every member of their `/clear` lineage (root, predecessors, and committed successors even if a successor record was deleted). */
export function expandParentSessionLineageIds(
  sessionIds: readonly string[],
  store: ParentSessionLineageStore | null = readAgentSessionRecordStore()
): Set<string> {
  const expanded = new Set<string>()
  const roots = new Set<string>()
  const records = store ? store.listRecords() : []
  const clearedFrom = new Map<string, string>()
  const clearedTo = new Map<string, string>()
  for (const record of records) {
    const next = readClearedReplacementId(record)
    if (next) {
      clearedFrom.set(next, record.sessionId)
      clearedTo.set(record.sessionId, next)
    }
  }
  const resolveRoot = (id: string): string =>
    isOrcaSessionId(id) ? canonicalOrcaSessionFromEdges(id, clearedFrom) : id
  for (const raw of sessionIds) {
    const id = raw.trim()
    if (!id) {
      continue
    }
    expanded.add(id)
    const root = resolveRoot(id)
    expanded.add(root)
    roots.add(root)
  }
  if (records.length === 0 || roots.size === 0) {
    return expanded
  }
  for (const record of records) {
    const recordRoot = resolveRoot(record.sessionId)
    if (!roots.has(recordRoot)) {
      continue
    }
    expanded.add(record.sessionId)
    expanded.add(recordRoot)
    let forward = clearedTo.get(record.sessionId)
    const visited = new Set<string>([record.sessionId])
    while (forward && !visited.has(forward)) {
      visited.add(forward)
      expanded.add(forward)
      forward = clearedTo.get(forward)
    }
  }
  return expanded
}

function isSessionOpenInStore(store: ParentSessionCloseLineageStore, sessionId: string): boolean {
  if (store.isSessionTabRetired) {
    return (
      !store.isSessionTabRetired(sessionId) || store.isSessionInBackground?.(sessionId) === true
    )
  }
  const visible = store.getVisibleSessionTabIndex?.()
  if (visible?.present) {
    return (
      visible.sessionIds.includes(sessionId) || store.isSessionInBackground?.(sessionId) === true
    )
  }
  return true
}

/** Return the lineage IDs whose bound terminals should be retired when closing `sessionId`; empty if `sessionId` is a superseded `/clear` predecessor whose successor is still open. */
export function resolveParentSessionIdsForClose(
  sessionId: string,
  store: ParentSessionCloseLineageStore | null = readAgentSessionRecordStore()
): Set<string> {
  if (store) {
    const records = store.listRecords()
    const byId = new Map(records.map((record) => [record.sessionId, record]))
    let head = sessionId
    const visited = new Set<string>([head])
    while (true) {
      const next = byId.get(head) ? readClearedReplacementId(byId.get(head)!) : null
      if (!next || visited.has(next)) {
        break
      }
      visited.add(next)
      head = next
    }
    if (head !== sessionId && byId.has(head) && isSessionOpenInStore(store, head)) {
      return new Set()
    }
  }
  return expandParentSessionLineageIds([sessionId], store)
}

/** Acquire a close fence for `sessionId` when `enabled`, skipping superseded `/clear` predecessors whose successor is open. */
export function beginParentSessionCloseForSession(
  sessionId: string,
  enabled: boolean,
  store: ParentSessionCloseLineageStore | null = readAgentSessionRecordStore()
): (ParentSessionCloseFenceHandle & { sessionIds: ReadonlySet<string> }) | null {
  if (!enabled) {
    return null
  }
  const sessionIds = resolveParentSessionIdsForClose(sessionId, store)
  if (sessionIds.size === 0) {
    return null
  }
  return { sessionIds, ...beginParentSessionCloseFence(sessionIds) }
}

/** Capture the close epoch for `rootId` before async terminal spawn; refuses if a close is already underway. */
export function captureParentSessionAdmissionEpoch(rootId: string): number {
  if ((closingHoldCountBySessionId.get(rootId) ?? 0) > 0) {
    throw Object.assign(
      new Error(`Orca agent session ${rootId} is closing. No terminal was created.`),
      { code: CODES.unknown }
    )
  }
  return closeEpochBySessionId.get(rootId) ?? 0
}

/** Hold a ref-counted close fence across `sessionIds`; call `markClosed()` once close/delete commits and always call `release()` in `finally`. */
export function beginParentSessionCloseFence(
  sessionIds: ReadonlySet<string>,
  opts: { markClosedImmediately?: boolean } = {}
): ParentSessionCloseFenceHandle {
  const tracked = [...sessionIds]
  let markedClosed = false
  const markClosed = (): void => {
    if (markedClosed) {
      return
    }
    markedClosed = true
    for (const id of tracked) {
      closeEpochBySessionId.set(id, (closeEpochBySessionId.get(id) ?? 0) + 1)
    }
  }
  for (const id of tracked) {
    closingHoldCountBySessionId.set(id, (closingHoldCountBySessionId.get(id) ?? 0) + 1)
  }
  if (opts.markClosedImmediately) {
    markClosed()
  }
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    for (const id of tracked) {
      const next = (closingHoldCountBySessionId.get(id) ?? 0) - 1
      if (next > 0) {
        closingHoldCountBySessionId.set(id, next)
      } else {
        closingHoldCountBySessionId.delete(id)
      }
    }
  }
  return { markClosed, release }
}

/** True when a parent close/delete is active or committed after `capturedEpoch` was taken at admission. */
export function isParentSessionClosedSinceAdmission(
  rootId: string,
  capturedEpoch: number
): boolean {
  return (
    (closingHoldCountBySessionId.get(rootId) ?? 0) > 0 ||
    (closeEpochBySessionId.get(rootId) ?? 0) !== capturedEpoch
  )
}

/** Retire a freshly spawned non-keep-open terminal whose parent session closed during async creation. */
export async function enforceParentSessionAdmissionFence(
  runtime: {
    closeParentSessionBoundTerminal?: (target: {
      handle: string
      worktreeId: string
      tabId: string | null
      orphaned: boolean
      ptyId: string | null
    }) => Promise<{ closed: boolean; refusalReason?: string }>
  },
  parentSession: { parentSessionId: string; admissionEpoch: number } | null,
  keepOpen: boolean,
  terminal: {
    isReattach?: boolean
    handle: string
    worktreeId: string
    tabId?: string
    ptyId?: string | null
  }
): Promise<void> {
  if (
    !parentSession ||
    keepOpen ||
    terminal.isReattach ||
    !isParentSessionClosedSinceAdmission(
      parentSession.parentSessionId,
      parentSession.admissionEpoch
    )
  ) {
    return
  }
  let retired = false
  let detail = 'cleanup unavailable'
  if (runtime.closeParentSessionBoundTerminal) {
    try {
      const outcome = await runtime.closeParentSessionBoundTerminal({
        handle: terminal.handle,
        worktreeId: terminal.worktreeId,
        tabId: terminal.tabId ?? null,
        orphaned: !terminal.tabId || !terminal.worktreeId,
        ptyId: terminal.ptyId ?? null
      })
      retired = outcome.closed
      if (!retired) {
        detail = outcome.refusalReason ?? 'close refused'
      }
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error)
      console.warn('[terminal-parent-session] failed retiring terminal after parent close', {
        handle: terminal.handle,
        parentSessionId: parentSession.parentSessionId,
        error
      })
    }
  }
  const message = retired
    ? `Orca agent session ${parentSession.parentSessionId} was closed while creating the terminal. The terminal was closed.`
    : `Orca agent session ${parentSession.parentSessionId} was closed while creating the terminal, and retiring ${terminal.handle} did not complete (${detail}).`
  throw Object.assign(new Error(message), { code: CODES.unknown })
}

export function resetTerminalParentSessionFenceForTests(): void {
  closeEpochBySessionId.clear()
  closingHoldCountBySessionId.clear()
}
