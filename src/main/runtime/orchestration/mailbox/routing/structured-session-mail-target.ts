/** Resolve structured-owned mail to a session turn, covering Run, session, Dispatch and worker-handle addresses. */

import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { errorMessage } from '../../../../../shared/errors/error-message'

import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RunRow } from '../../db/orchestration-records'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import type { StructuredPointerTarget } from '../structured-pointer/structured-mailbox-pointer-delivery'
import {
  addressableSessionParty,
  structuredSessionMailReach
} from './structured-session-mail-address'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import { chatAssigneeSessionId } from '../../workers/lifecycle/chat-assignee'
import { structuredWorkerCustody } from '../../terminal-authority/structured-sessions/structured-worker-authority'

/** Who holds a mailbox: the chat session its mail reaches; someone else (a terminal, a released worker,
 *  another host, an ended conversation); or a fact needed to decide that cannot be read now. */
export type StructuredMailboxCustody = StructuredPointerTarget | 'elsewhere' | 'unverifiable'

/** Any lineage session's custody: its live reachable session, or why mail cannot reach it. */
export function structuredSessionMailCustody(
  sessionId: string,
  db: OrchestrationDb | null | undefined,
  store: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): StructuredMailboxCustody {
  if (!store) {
    return 'unverifiable'
  }
  const record = store.getRecord(sessionId)
  if (!record) {
    return store.isSessionUnreadable?.(sessionId) ? 'unverifiable' : 'elsewhere'
  }
  const reach = structuredSessionMailReach(store, record, db)
  if (reach.kind === 'reachable') {
    return { sessionId: reach.session.sessionId, dispatchId: null }
  }
  return reach.kind === 'unverifiable' ? 'unverifiable' : 'elsewhere'
}

/** Whether the address is of a kind a chat can own; a terminal's own handle never is. */
export function chatMayHoldMailbox(mailboxHandle: string): boolean {
  return (
    mailboxHandle.startsWith('dispatch:') ||
    mailboxHandle.startsWith('run:') ||
    mailboxHandle.startsWith(ORCA_SESSION_ADDRESS_PREFIX) ||
    isStructuredWorkerHandle(mailboxHandle)
  )
}

function withDispatch(custody: StructuredMailboxCustody, dispatchId: string | null) {
  return typeof custody === 'object' ? { ...custody, dispatchId } : custody
}

function workerMailCustody(
  handle: string,
  db: OrchestrationDb | null | undefined,
  /** Undefined: direct mail, routed through the worker's active Dispatch if it has one. */
  dispatchId?: string | null
): StructuredMailboxCustody {
  const worker = structuredWorkerCustody(handle, db)
  if (typeof worker !== 'object') {
    return worker
  }
  // Direct worker mail goes through its active Dispatch, or a session-scoped ledger between Dispatches.
  const active =
    dispatchId === undefined
      ? (db?.dispatchLookup.findActiveDispatchForAssignee(handle, worker.identity.paneKey)?.id ??
        null)
      : dispatchId
  return { sessionId: worker.running.sessionId, dispatchId: active }
}

/** Read off the durable row: released workers stay out of the identity registry. */
function isReleasedStructuredWorker(
  handle: string,
  db: OrchestrationDb | null | undefined
): boolean {
  return (
    isStructuredWorkerHandle(handle) &&
    db?.workerTerminals.getWorkerTerminalResourceByHandle(handle)?.release_state === 'released'
  )
}

/** A released worker may still coordinate through its chat. Only a known absence rules out delivery. */
export function runHasNoQuestionReader(
  db: OrchestrationDb,
  run: RunRow,
  hasWaiter: boolean
): boolean {
  const handle = run.coordinator_handle
  if (
    hasWaiter ||
    run.home_database === 'remote' ||
    (handle ? !isReleasedStructuredWorker(handle, db) : run.coordinator_pane_key !== null)
  ) {
    return false
  }
  const sessionId = currentRunCoordinatorOrcaSessionId(run)
  if (!sessionId) {
    return true
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return false
  }
  const record = store.getRecord(sessionId)
  if (!record) {
    return !store.isSessionUnreadable?.(sessionId)
  }
  // A standalone coordinator can return to its retained chat and read the Run mailbox.
  if (!handle) {
    return false
  }
  const reach = structuredSessionMailReach(store, record, db)
  return reach.kind === 'ended' && reach.reason === 'closed'
}

/** Every structured-owned mailbox: Run, session address, Dispatch and direct worker handle. Only a
 *  readable fact naming someone else is `elsewhere`; a fact that cannot be read is `unverifiable`. */
export function structuredMailboxCustody(
  mailboxHandle: string,
  db: OrchestrationDb | null | undefined
): StructuredMailboxCustody {
  if (mailboxHandle.startsWith('run:')) {
    const run = db?.runs.getRun(mailboxHandle.slice('run:'.length))
    if (!run) {
      return 'elsewhere'
    }
    // Coordinators need Run nudges after turns end; no blocking check waiter or Dispatch is required.
    const handle = run.coordinator_handle
    if (handle) {
      const custody = workerMailCustody(handle, db, null)
      if (custody !== 'elsewhere' || !isReleasedStructuredWorker(handle, db)) {
        return custody
      }
    }
    // No coordinator handle, or orchestration released it: the chat coordinates as its current session.
    const sessionId = currentRunCoordinatorOrcaSessionId(run)
    return sessionId ? structuredSessionMailCustody(sessionId, db) : 'elsewhere'
  }
  if (mailboxHandle.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const sessionId = parseOrcaSessionAddress(mailboxHandle)
    return sessionId ? structuredSessionMailCustody(sessionId, db) : 'elsewhere'
  }
  if (!mailboxHandle.startsWith('dispatch:')) {
    return workerMailCustody(mailboxHandle, db)
  }
  const dispatch = db?.dispatches.getDispatchContextById(mailboxHandle.slice('dispatch:'.length))
  // A Dispatch's mail follows its Task: none reaches the chat before it took the Task, or after it ended or was stopped.
  if (
    !dispatch?.assignee_handle ||
    dispatch.status !== 'dispatched' ||
    !dispatchReadsMail(dispatch)
  ) {
    return 'elsewhere'
  }
  const chat = chatAssigneeSessionId(dispatch.assignee_handle)
  return chat
    ? withDispatch(structuredSessionMailCustody(chat, db), dispatch.id)
    : workerMailCustody(dispatch.assignee_handle, db, dispatch.id)
}

/** Re-derive Run, direct and active-Dispatch mail on each idle edge, including root mail for /clear successors. */
export function structuredSessionOwnedMailboxes(sessionId: string, db: OrchestrationDb): string[] {
  const party = isOrcaSessionId(sessionId) ? addressableSessionParty(sessionId, db) : null
  if (!party) {
    return []
  }
  const mailboxes = db.runs.runsBoundToCoordinator(party).map((run) => `run:${run.id}`)
  // Direct mail can name any session of the lineage (item mail names the live one), not only its root.
  const lineage = resolveLineageRunningSession(readAgentSessionRecordStore(), party.orcaSessionId)
  const members = lineage.lineage.filter(isOrcaSessionId).map(formatOrcaSessionAddress)
  const addresses = new Set<string>([party.address, ...members])
  for (const address of addresses) {
    if (db.foreignDirectMail.getUnreadDirectMessageTypes(address).length > 0) {
      mailboxes.push(address)
    }
  }
  // Re-derive Dispatch mail through current party identity; a cleared or restarted session has no future idle edge.
  const dispatch = db.dispatchLookup.findActiveDispatchForAssignee(
    party.address,
    party.paneKey ?? undefined
  )
  if (dispatch) {
    mailboxes.push(`dispatch:${dispatch.id}`)
  }
  return mailboxes
}

/** Open an existing DB to redrive restart mail; no file means no mail and creates no DB. */
export function structuredSessionIdleEdgeMailboxes(
  sessionId: string,
  openDb: () => OrchestrationDb | null
): string[] {
  let db: OrchestrationDb | null
  try {
    db = openDb()
  } catch (error) {
    console.warn('[orchestration] skipped a structured session mail edge: no database', {
      sessionId,
      error: errorMessage(error)
    })
    return []
  }
  return db ? structuredSessionOwnedMailboxes(sessionId, db) : []
}
