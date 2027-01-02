import type { OrchestrationDbConnection } from '../orchestration-db'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow,
  WorkerDispatchRow
} from '../orchestration-records'
import type {
  WorkerTerminalArchiveRow,
  WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import {
  DISPATCH_CONTEXT_COLUMN_LIST,
  REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST,
  WORKER_DISPATCH_COLUMN_LIST,
  WORKER_TERMINAL_RESOURCE_COLUMN_LIST
} from '../row-column-lists'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { StructuredWorkerIdentity } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { formerlyOwnedResourceIdSql } from '../worker-terminal/worker-terminal-prior-owner-index'
import { chatAssigneeSessionId } from '../../workers/lifecycle/chat-assignee'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { parseWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'

export type FederationArchiveReadSnapshot =
  | { kind: 'not_found' }
  | {
      kind: 'attachment'
      attachment: RemoteDispatchAttachmentRow
      archive: WorkerTerminalArchiveRow | null
      candidateSessionIds: string[]
      structuredIdentity: StructuredWorkerIdentity | null
    }
  | {
      kind: 'peer_dispatch'
      dispatch: DispatchContextRow
      worker: WorkerDispatchRow | null
      resource: WorkerTerminalResourceRow | null
      isPriorOwner: boolean
      archive: WorkerTerminalArchiveRow | null
      neverStartedWithoutOutput: boolean
      candidateSessionIds: string[]
      structuredIdentity: StructuredWorkerIdentity | null
    }

function addCandidate(out: Set<string>, sessionId: string | null | undefined): void {
  if (typeof sessionId === 'string' && sessionId.length > 0) {
    out.add(sessionId)
  }
}

function readArchiveRow(
  db: OrchestrationDbConnection['db'],
  dispatchId: string
): WorkerTerminalArchiveRow | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT names all columns of worker_terminal_archives.
  const row = db
    .prepare(
      `SELECT dispatch_id, resource_id, kind, content, created_at
         FROM worker_terminal_archives
        WHERE dispatch_id = ?`
    )
    .get(dispatchId) as WorkerTerminalArchiveRow | undefined
  return row ?? null
}

function readStructuredIdentityForHandle(
  db: OrchestrationDbConnection['db'],
  handle: string | null | undefined,
  preloadedResource: WorkerTerminalResourceRow | null
): StructuredWorkerIdentity | null {
  if (!handle || !isStructuredWorkerHandle(handle)) {
    return null
  }
  const row =
    preloadedResource?.terminal_handle === handle
      ? preloadedResource
      : (() => {
          const found = db
            .prepare(
              `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
                 FROM worker_terminal_resources
                WHERE terminal_handle = ?
                ORDER BY rowid DESC
                LIMIT 1`
            )
            .get(handle)
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches WorkerTerminalResourceRow.
          return (found as WorkerTerminalResourceRow | undefined) ?? null
        })()
  if (!row?.pane_key || !row.process_incarnation || !row.worktree_id) {
    return null
  }
  const sessionId = sessionIdFromStructuredWorkerIncarnation(row.process_incarnation)
  const hostScope = parseWorkerTerminalHostScope(row.host_scope)
  if (!sessionId || !hostScope || hostScope.kind !== 'local') {
    return null
  }
  return {
    handle: row.terminal_handle,
    sessionId,
    agent: null,
    paneKey: row.pane_key,
    processIncarnation: row.process_incarnation,
    worktreeId: row.worktree_id,
    hostScope
  }
}

function addResourceCandidates(
  out: Set<string>,
  db: OrchestrationDbConnection['db'],
  worker: WorkerDispatchRow | null,
  dispatch: DispatchContextRow,
  resource: WorkerTerminalResourceRow | null
): void {
  addCandidate(
    out,
    resource?.terminal_handle ? chatAssigneeSessionId(resource.terminal_handle) : null
  )
  addCandidate(out, sessionIdFromStructuredWorkerIncarnation(resource?.process_incarnation))
  const handle = worker?.agent_terminal_handle ?? dispatch.assignee_handle
  if (!handle) {
    return
  }
  addCandidate(out, chatAssigneeSessionId(handle))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT returns process_incarnation when present.
  const row = db
    .prepare(
      `SELECT process_incarnation
         FROM worker_terminal_resources
        WHERE terminal_handle = ?
        ORDER BY rowid DESC
        LIMIT 1`
    )
    .get(handle) as { process_incarnation?: string | null } | undefined
  addCandidate(out, sessionIdFromStructuredWorkerIncarnation(row?.process_incarnation))
}

function failedStartWithoutOutput(
  db: OrchestrationDbConnection['db'],
  worker: WorkerDispatchRow | null,
  dispatch: DispatchContextRow
): boolean {
  if (worker?.state !== 'failed') {
    return false
  }
  let reusesTerminal = false
  try {
    const parsed: unknown = JSON.parse(worker.start_options)
    reusesTerminal =
      typeof parsed === 'object' && parsed !== null && 'terminal' in parsed && !!parsed.terminal
  } catch {
    reusesTerminal = false
  }
  const hasFederated = Boolean(
    db.prepare(`SELECT 1 FROM federated_dispatches WHERE dispatch_id = ?`).get(worker.dispatch_id)
  )
  const unboundReuse =
    reusesTerminal &&
    !dispatch.assignee_handle &&
    !dispatch.assignee_orca_session_id &&
    !hasFederated
  return !(Boolean(worker.agent_terminal_handle || dispatch.assignee_handle) && !unboundReuse)
}

/**
 * Pure read-only eligibility + archive snapshot for `orchestration.federationReadArchive`.
 * Runs inside the orchestration reader thread's single snapshot so main performs zero SQLite reads.
 */
export function readFederationArchiveSnapshot(
  connection: OrchestrationDbConnection,
  args: { dispatchId: string; callerFingerprint: string }
): FederationArchiveReadSnapshot {
  const { db } = connection
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches RemoteDispatchAttachmentRow.
  const attachment = db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST}
         FROM remote_dispatch_attachments
        WHERE dispatch_id = ?`
    )
    .get(args.dispatchId) as RemoteDispatchAttachmentRow | undefined
  if (attachment && attachment.home_peer_fingerprint === args.callerFingerprint) {
    const resourceRow = db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
           FROM worker_terminal_resources
          WHERE owner_dispatch_id = ?`
      )
      .get(args.dispatchId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches WorkerTerminalResourceRow.
    const resource = (resourceRow as WorkerTerminalResourceRow | undefined) ?? null
    const candidates = new Set<string>()
    addCandidate(candidates, chatAssigneeSessionId(attachment.terminal_handle))
    addCandidate(
      candidates,
      sessionIdFromStructuredWorkerIncarnation(attachment.process_incarnation)
    )
    addCandidate(candidates, chatAssigneeSessionId(resource?.terminal_handle))
    addCandidate(
      candidates,
      sessionIdFromStructuredWorkerIncarnation(resource?.process_incarnation)
    )
    return {
      kind: 'attachment',
      attachment,
      archive: readArchiveRow(db, args.dispatchId),
      candidateSessionIds: [...candidates],
      structuredIdentity: readStructuredIdentityForHandle(db, attachment.terminal_handle, resource)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches DispatchContextRow.
  const dispatch = db
    .prepare(
      `SELECT ${DISPATCH_CONTEXT_COLUMN_LIST}
         FROM dispatch_contexts
        WHERE id = ?`
    )
    .get(args.dispatchId) as DispatchContextRow | undefined
  if (!dispatch) {
    return { kind: 'not_found' }
  }
  const peerRunRow: unknown = db
    .prepare(`SELECT peer_fingerprint FROM peer_runs WHERE run_id = ?`)
    .get(dispatch.run_id)
  const peerFingerprint =
    peerRunRow && typeof peerRunRow === 'object' && 'peer_fingerprint' in peerRunRow
      ? peerRunRow.peer_fingerprint
      : undefined
  if (peerFingerprint !== args.callerFingerprint) {
    return { kind: 'not_found' }
  }
  const workerRow = db
    .prepare(
      `SELECT ${WORKER_DISPATCH_COLUMN_LIST}
         FROM worker_dispatches
        WHERE dispatch_id = ?`
    )
    .get(args.dispatchId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches WorkerDispatchRow.
  const worker = (workerRow as WorkerDispatchRow | undefined) ?? null
  const resourceRow = db
    .prepare(
      `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
         FROM worker_terminal_resources
        WHERE owner_dispatch_id = ?`
    )
    .get(args.dispatchId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches WorkerTerminalResourceRow.
  let resource = (resourceRow as WorkerTerminalResourceRow | undefined) ?? null
  let isPriorOwner = false
  if (!resource) {
    const priorRow = db
      .prepare(
        `SELECT ${WORKER_TERMINAL_RESOURCE_COLUMN_LIST}
           FROM worker_terminal_resources
          WHERE id = ${formerlyOwnedResourceIdSql('?')}`
      )
      .get(args.dispatchId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit column list matches WorkerTerminalResourceRow.
    resource = (priorRow as WorkerTerminalResourceRow | undefined) ?? null
    isPriorOwner = resource !== null
  }
  const candidates = new Set<string>()
  addCandidate(candidates, dispatch.assignee_orca_session_id)
  addCandidate(candidates, chatAssigneeSessionId(dispatch.assignee_handle ?? null))
  addCandidate(candidates, sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation))
  // Never inspect the follow-up's mutable resource session when reading a prior owner's archive.
  if (!isPriorOwner) {
    addResourceCandidates(candidates, db, worker, dispatch, resource)
  }
  const structuredHandle = worker?.agent_terminal_handle ?? dispatch.assignee_handle
  return {
    kind: 'peer_dispatch',
    dispatch,
    worker,
    resource,
    isPriorOwner,
    archive: readArchiveRow(db, args.dispatchId),
    neverStartedWithoutOutput: failedStartWithoutOutput(db, worker, dispatch),
    candidateSessionIds: [...candidates],
    structuredIdentity: readStructuredIdentityForHandle(
      db,
      structuredHandle,
      isPriorOwner ? null : resource
    )
  }
}
