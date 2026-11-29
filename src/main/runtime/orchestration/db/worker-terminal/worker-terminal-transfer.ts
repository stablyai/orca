import {
  WORKER_SETTLED_STATES,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { isEquivalentPaneKey } from '../pane-key-match'
import { createPreviousCustodianLookup } from './worker-custody-read'
import type { OrchestrationDb } from '../orchestration-db'

export type RetainedWorkerTerminal = {
  resourceId: string
  ownerDispatchId: string
  handle: string
}

export type RetainedWorkerAuthority = RetainedWorkerTerminal & {
  paneKey: string
  processIncarnation: string
  hostScope: string
}

export function refuseUnsettledWorkerTerminalRelease(row: WorkerTerminalResourceRow): void {
  const state = row.release_state
  if (state === 'requested' || state === 'releasing' || state === 'unknown') {
    const reason =
      state === 'unknown'
        ? `an unconfirmed release; check worker-show for Dispatch ${row.owner_dispatch_id}`
        : 'a release in progress'
    throw new OrchestrationError(
      'terminal_busy',
      `Terminal ${row.terminal_handle} has ${reason}. No effects were applied.`,
      { effectsApplied: false, dispatchId: row.owner_dispatch_id }
    )
  }
}

/** The follow-up may take only the row its admission selected, while holding the write transaction. */
export function requireRetainedWorkerTerminal(
  db: OrchestrationDb,
  selected: RetainedWorkerAuthority,
  worktreeId: string | null
): void {
  const row = db.getWorkerTerminalResource(selected.resourceId)
  if (row?.owner_dispatch_id === selected.ownerDispatchId) {
    refuseUnsettledWorkerTerminalRelease(row)
  }
  const owner = db.getWorkerDispatch(selected.ownerDispatchId)
  if (
    !row ||
    row.owner_dispatch_id !== selected.ownerDispatchId ||
    row.terminal_handle !== selected.handle ||
    row.pane_key !== selected.paneKey ||
    row.process_incarnation !== selected.processIncarnation ||
    row.host_scope !== selected.hostScope ||
    row.worktree_id !== worktreeId ||
    row.ownership_state !== 'owned' ||
    !['not_requested', 'retained'].includes(row.release_state) ||
    !owner ||
    !WORKER_SETTLED_STATES.includes(owner.state) ||
    db.findActiveDispatchForAssignee(selected.handle, selected.paneKey) ||
    db.workerTerminalResourceHasIdentityConflict(row.id)
  ) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `Terminal ${selected.handle} no longer has one settled resource held by Dispatch ${selected.ownerDispatchId}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** The exact retained session a `--same-session` retry was admitted for: its row and live process. */
export type RetainedSessionPin = RetainedWorkerAuthority & { worktreeId: string }

/** Retained rows a retry may take: kept open by a person, never one retained for recovery or takeover. */
const RETRY_REUSABLE_RETAINED_REASONS: readonly (string | null)[] = ['user_requested', 'user_kept']

/** Under the caller's write transaction: the pinned row is still the retried Dispatch's, unreleased,
 *  with the same pane and process, so a retry never takes a released, closing or replaced session. */
export function requireRetainedSessionOfRetry(db: OrchestrationDb, pin: RetainedSessionPin): void {
  requireRetainedWorkerTerminal(db, pin, pin.worktreeId)
  const row = db.getWorkerTerminalResource(pin.resourceId)
  if (
    row?.release_state === 'retained' &&
    !RETRY_REUSABLE_RETAINED_REASONS.includes(row.retained_reason)
  ) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `Terminal ${pin.handle} is retained for ${row.retained_reason ?? 'recovery'}, not kept open for reuse. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

// Finds an owned, settled, exact-match resource for an explicitly reused terminal.
export function findTransferableWorkerTerminalResource(
  this: OrchestrationDb,
  params: {
    terminalHandle: string
    paneKey: string | null
    processIncarnation: string | null
    hostScope: string | null
  }
): WorkerTerminalResourceRow | undefined {
  if (!params.paneKey || !params.processIncarnation) {
    return undefined
  }
  const candidates = this.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
        WHERE process_incarnation = ? AND host_scope IS ?
          AND ownership_state != 'released'`
    )
    .all(params.processIncarnation, params.hostScope) as WorkerTerminalResourceRow[]
  const exact = candidates.filter(
    (candidate) =>
      candidate.pane_key &&
      params.paneKey &&
      isEquivalentPaneKey(candidate.pane_key, params.paneKey) &&
      candidate.process_incarnation === params.processIncarnation &&
      candidate.host_scope === params.hostScope
  )
  if (
    exact.some((candidate) =>
      ['requested', 'releasing', 'unknown'].includes(candidate.release_state)
    )
  ) {
    throw new OrchestrationError(
      'terminal_release_in_progress',
      `Terminal ${params.terminalHandle} has a release in progress; wait for cleanup or use another terminal.`
    )
  }
  return exact.find(
    (candidate) =>
      candidate.ownership_state === 'owned' &&
      ['not_requested', 'retained'].includes(candidate.release_state) &&
      ['succeeded', 'failed', 'stopped', 'abandoned'].includes(
        this.getWorkerDispatch(candidate.owner_dispatch_id)?.state ??
          this.getRemoteDispatchAttachment(candidate.owner_dispatch_id)?.state ??
          ''
      )
  )
}

/** The pane and process a new Dispatch would claim, as its custody row records them. */
export type NewWorkAssignee = {
  assigneeHandle: string
  assigneePaneKey?: string
  processIncarnation?: string
  hostScope?: string | null
}

/** Why a terminal or chat cannot take new work now: an active Dispatch on it or its pane (handle remint
 * cannot dodge that), or a finished Dispatch's custody that only worker-start transfers. */
function newWorkRefusal(
  db: OrchestrationDb,
  assignee: NewWorkAssignee,
  taskId: string
): Error | null {
  const { assigneeHandle, assigneePaneKey } = assignee
  const existing = db.findActiveDispatchForAssignee(assigneeHandle, assigneePaneKey)
  if (existing) {
    return new Error(
      `Terminal ${assigneeHandle} already has an active dispatch (${existing.id} for task ${existing.task_id})`
    )
  }
  let held: WorkerTerminalResourceRow | undefined
  try {
    held =
      assigneePaneKey && assignee.processIncarnation
        ? db.findTransferableWorkerTerminalResource({
            terminalHandle: assigneeHandle,
            paneKey: assigneePaneKey,
            processIncarnation: assignee.processIncarnation,
            hostScope: assignee.hostScope ?? null
          })
        : undefined
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return error
    }
    throw error
  }
  return held
    ? new OrchestrationError(
        'invalid_argument',
        `Terminal ${assigneeHandle} is still held by finished Dispatch ${held.owner_dispatch_id}. Start this Task on it with \`orca orchestration worker-start --task ${taskId} --terminal ${assigneeHandle}\`.`
      )
    : null
}

export function assertTakesNewWork(
  db: OrchestrationDb,
  assignee: NewWorkAssignee,
  taskId: string
): void {
  const refusal = newWorkRefusal(db, assignee, taskId)
  if (refusal) {
    throw refusal
  }
}

/** The same rule as a census filter, so the coordinator never selects what dispatch refuses. */
export function takesNewWork(db: OrchestrationDb, assignee: NewWorkAssignee): boolean {
  return newWorkRefusal(db, assignee, '<task_id>') === null
}

export function workerTerminalResourceHasIdentityConflict(
  this: OrchestrationDb,
  resourceId: string
): boolean {
  const resource = this.getWorkerTerminalResource(resourceId)
  if (!resource?.pane_key || !resource.process_incarnation) {
    return true
  }
  const candidates = this.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
        WHERE process_incarnation = ? AND host_scope IS ?
          AND id != ? AND ownership_state != 'released'`
    )
    .all(
      resource.process_incarnation,
      resource.host_scope,
      resource.id
    ) as WorkerTerminalResourceRow[]
  return candidates.some(
    (candidate) =>
      candidate.pane_key &&
      isEquivalentPaneKey(candidate.pane_key, resource.pane_key as string) &&
      candidate.process_incarnation === resource.process_incarnation &&
      candidate.host_scope === resource.host_scope
  )
}

const WORKER_TERMINAL_INCARNATION_PREFIX_SQL = `SELECT * FROM worker_terminal_resources
  WHERE process_incarnation >= ? AND process_incarnation < ? ORDER BY updated_at DESC`

function incarnationPrefixUpperBound(prefix: string): string | null {
  if (prefix.length === 0) {
    return null
  }
  const lastCode = prefix.charCodeAt(prefix.length - 1)
  // Stay below UTF-16 surrogates so +1 is a valid UTF-8 code point in SQLite BINARY collation.
  if (lastCode >= 0xd7ff) {
    return null
  }
  return `${prefix.slice(0, -1)}${String.fromCharCode(lastCode + 1)}`
}

/** Every resource whose process incarnation starts with `prefix`, newest first. */
export function listWorkerTerminalResourcesByIncarnationPrefix(
  this: OrchestrationDb,
  prefix: string
): WorkerTerminalResourceRow[] {
  if (prefix.length === 0) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table is exactly its row shape.
    return this.db
      .prepare(
        `SELECT * FROM worker_terminal_resources
          WHERE process_incarnation IS NOT NULL ORDER BY updated_at DESC`
      )
      .all() as WorkerTerminalResourceRow[]
  }
  const upperBound = incarnationPrefixUpperBound(prefix)
  if (upperBound !== null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table is exactly its row shape.
    return this.db
      .prepare(WORKER_TERMINAL_INCARNATION_PREFIX_SQL)
      .all(prefix, upperBound) as WorkerTerminalResourceRow[]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table is exactly its row shape.
  return this.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
        WHERE substr(process_incarnation, 1, ?) = ? ORDER BY updated_at DESC`
    )
    .all([...prefix].length, prefix) as WorkerTerminalResourceRow[]
}

const IDENTITY_COHORT_SQL =
  'SELECT * FROM worker_terminal_resources WHERE process_incarnation = ? AND host_scope IS ?'

export function previousCustodianLookup(db: OrchestrationDb) {
  return createPreviousCustodianLookup({
    owned: (id) => db.getWorkerTerminalResourceByOwner(id),
    cohort: (incarnation, host) => readCustodyCohort(db, incarnation, host)
  })
}

export type WorkerTerminalTransferMethods = {
  findTransferableWorkerTerminalResource: typeof findTransferableWorkerTerminalResource
  workerTerminalResourceHasIdentityConflict: typeof workerTerminalResourceHasIdentityConflict
  listWorkerTerminalResourcesByIncarnationPrefix: typeof listWorkerTerminalResourcesByIncarnationPrefix
}

export function attachWorkerTerminalTransfer(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    findTransferableWorkerTerminalResource,
    workerTerminalResourceHasIdentityConflict,
    listWorkerTerminalResourcesByIncarnationPrefix
  })
}

export function readCustodyCohort(
  db: OrchestrationDb,
  incarnation: string,
  host: string | null
): WorkerTerminalResourceRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The complete table projection is the resource row contract.
  return db.db.prepare(IDENTITY_COHORT_SQL).all(incarnation, host) as WorkerTerminalResourceRow[]
}
