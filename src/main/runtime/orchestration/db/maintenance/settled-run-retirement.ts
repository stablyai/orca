import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { readRemovedWorkWatermark } from '../reset/removed-orchestration-work-read'
import { forgetUnownedRemovedWork } from './settled-run-retention'
import {
  isRetiredRun,
  isRunShellRetired,
  runParties,
  scanRetiredRunParties
} from './settled-run-retirement-scan'
import {
  forgetRetiringRunWrites,
  isRetiringRunMailbox,
  isRetiringRunWritten,
  unwatchRetiringRun,
  watchRetiringRun
} from './run-retirement-write-watch'

const DISPATCH_IDS = 'SELECT id FROM dispatch_contexts WHERE run_id = ?1'
const MESSAGE_IDS = 'SELECT id FROM messages WHERE run_id = ?1'
// Its every role, so the lookup can use the (role, run_id) index instead of scanning.
const LEGACY_PRINCIPAL_WHERE = "role IN ('coordinator', 'worker') AND run_id = ?1"
const LEGACY_PRINCIPAL_IDS = `SELECT id FROM legacy_compatibility_principals WHERE ${LEGACY_PRINCIPAL_WHERE}`

type ChildDeleteSpec = {
  table: string
  where: string
  pageSelect?: string
  skipIfEmpty?: boolean
  pageRows?: number
}

const byDispatch = (table: string, column = 'dispatch_id', pageRows?: number): ChildDeleteSpec => ({
  table,
  where: `${column} IN (${DISPATCH_IDS})`,
  pageSelect: `SELECT t.rowid FROM dispatch_contexts d JOIN ${table} t ON t.${column} = d.id WHERE d.run_id = ?1 LIMIT ?2`,
  skipIfEmpty: true,
  pageRows
})

const byMessage = (table: string, pageRows?: number): ChildDeleteSpec => ({
  table,
  where: `message_id IN (${MESSAGE_IDS})`,
  pageSelect: `SELECT t.rowid FROM messages m JOIN ${table} t ON t.message_id = m.id WHERE m.run_id = ?1 LIMIT ?2`,
  skipIfEmpty: true,
  pageRows
})

const byLegacyPrincipal = (table: string): ChildDeleteSpec => ({
  table,
  where: `principal_id IN (${LEGACY_PRINCIPAL_IDS})`,
  pageSelect: `SELECT t.rowid FROM legacy_compatibility_principals p JOIN ${table} t ON t.principal_id = p.id WHERE p.role IN ('coordinator', 'worker') AND p.run_id = ?1 LIMIT ?2`,
  skipIfEmpty: true
})

// Dispatch-keyed rows go first, while each Dispatch still names its Run for removed-work capture.
// Each is deleted a page at a time and the Run row goes last, so the next pass finishes an interrupted one.
const RUN_CHILD_DELETES: readonly ChildDeleteSpec[] = [
  // Saved output copies run to 256 KB each.
  byDispatch('worker_terminal_archives', 'dispatch_id', 8),
  byDispatch('federation_relay_items', 'dispatch_id', 32),
  byDispatch('federation_relay_sequences'),
  byDispatch('remote_questions'),
  byDispatch('remote_dispatch_attachments'),
  byDispatch('attempt_observation_facts'),
  byDispatch('worker_terminal_resources', 'owner_dispatch_id', 32),
  byDispatch('worker_presence'),
  byDispatch('message_dispatch_provenance'),
  byMessage('message_dispatch_provenance'),
  byMessage('structured_mail_sends'),
  byLegacyPrincipal('legacy_operation_receipts'),
  byLegacyPrincipal('legacy_mail_receipts'),
  { table: 'legacy_compatibility_principals', where: LEGACY_PRINCIPAL_WHERE },
  { table: 'question_threads', where: 'run_id = ?1' },
  { table: 'decision_gates', where: 'run_id = ?1' },
  { table: 'deliveries', where: 'run_id = ?1' },
  // Retired atomically with worker_dispatches and federated_dispatches per 32-row page,
  // before messages so worker_dock_dispatch_removed drops worker_dock_facts before report deletes.
  { table: 'dispatch_contexts', where: 'run_id = ?1', pageRows: 32 },
  // Each message row updates about 17 indexes.
  { table: 'messages', where: 'run_id = ?1', pageRows: 32 },
  { table: 'tasks', where: 'run_id = ?1' },
  { table: 'orchestration_pipeline_stage_state', where: 'run_id = ?1', skipIfEmpty: true },
  { table: 'orchestration_chart_refusals', where: 'run_id = ?1', skipIfEmpty: true },
  { table: 'orchestration_seat_bindings', where: 'run_id = ?1', skipIfEmpty: true },
  { table: 'orchestration_run_blueprints', where: 'run_id = ?1', skipIfEmpty: true },
  { table: 'structured_pointer_operations', where: "mailbox_handle = 'run:' || ?1" },
  // The deletes above record each Task, Dispatch and worker row; the Run's own delete would drop all.
  { table: 'removed_orchestration_work', where: 'run_id = ?1' }
]

/** Rows one retention step deletes from one table, small enough to keep each step short. */
const RUN_CHILD_PAGE_ROWS = 128

const RUN_CHILD_PAGES = RUN_CHILD_DELETES.map(
  ({ table, where, pageSelect, skipIfEmpty, pageRows }) => ({
    table,
    rows: pageRows ?? RUN_CHILD_PAGE_ROWS,
    emptyCheck: skipIfEmpty ? `SELECT 1 FROM ${table} LIMIT 1` : null,
    sql: `DELETE FROM ${table} WHERE rowid IN (${pageSelect ?? `SELECT rowid FROM ${table} WHERE ${where} LIMIT ?2`})`
  })
)

const RUN_DELETES = [
  ...RUN_CHILD_DELETES.flatMap(({ table, where }) =>
    table === 'dispatch_contexts'
      ? [
          `DELETE FROM worker_dispatches WHERE dispatch_id IN (${DISPATCH_IDS})`,
          `DELETE FROM federated_dispatches WHERE dispatch_id IN (${DISPATCH_IDS})`,
          `DELETE FROM ${table} WHERE ${where}`
        ]
      : [`DELETE FROM ${table} WHERE ${where}`]
  ),
  // Its triggers drop the Run's coordinator handles and removed-work records.
  'DELETE FROM runs WHERE id = ?1'
]

export type RunPartyLiveness = {
  isLiveHandle(handle: string): boolean
  isLivePane(paneKey: string): boolean
  /** Mailboxes a reader is blocked on, in memory, so every page can ask; there are few at a time. */
  waitedMailboxes(): Iterable<string>
  /** True when external hold state changed mid-retirement, revalidating before deleting. */
  hasExternalHoldChange?: () => boolean
}

function isLiveRunParty(party: string, liveness: RunPartyLiveness): boolean {
  return party.startsWith('pane:')
    ? liveness.isLivePane(party.slice('pane:'.length))
    : liveness.isLiveHandle(party.slice('handle:'.length))
}

/**
 * Deletes one settled Run in bounded steps, one per `next()`, each its own transaction: its
 * settlement checks and parties are read a page at a time, then its rows a page of one table at a
 * time, then the Run row. It keeps the Run when a coordinator it bound, a reader of its unread
 * mail or its worker terminal is live, read first and again before the Run row (panes and blocked
 * readers, read in memory, on every page), or once anything writes to the Run: fully checked first
 * and before the Run row, and before every page by the write watch, which sees a write in place as
 * well as a new row. A step interrupted by a quit or crash leaves only fewer settled rows.
 */
export type RetireSettledRunStep = void | 'before-delete'

export function* retireSettledRun(
  orchestrationDb: OrchestrationDb,
  runId: string,
  liveness: RunPartyLiveness
): Generator<RetireSettledRunStep, boolean> {
  const { db } = orchestrationDb
  if (!isRunShellRetired(db, runId)) {
    return false
  }
  watchRetiringRun(orchestrationDb, runId)
  try {
    const parties = yield* scanRetiredRunParties(orchestrationDb, runId)
    if (!parties) {
      return false
    }
    const checkedParties = [...parties]
    const anyPartyLive = (): boolean =>
      checkedParties.some((party) => isLiveRunParty(party, liveness))
    // A handle's liveness reads the database; a pane's is a lookup, and a re-minted terminal keeps its
    // pane. A reader that started mid-way on the Run's or a Dispatch's mailbox, such as a pane-less
    // wait, is found among the few waiting.
    const panes = checkedParties.filter((party) => party.startsWith('pane:'))
    const anyPartySeenLive = (): boolean =>
      panes.some((party) => isLiveRunParty(party, liveness)) ||
      [...liveness.waitedMailboxes()].some(
        (handle) => parties.has(`handle:${handle}`) || isRetiringRunMailbox(orchestrationDb, handle)
      )
    if (anyPartyLive()) {
      return false
    }
    for (let next = 0; next < RUN_CHILD_PAGES.length;) {
      yield 'before-delete'
      const from = next
      const step = runLifecycleWriteTransaction(db, 'orchestration_run_retention', () => {
        if (anyPartySeenLive() || isRetiringRunWritten(orchestrationDb)) {
          return undefined
        }
        if (liveness.hasExternalHoldChange?.()) {
          return 'revalidate' as const
        }
        const watermark = readRemovedWorkWatermark(db)
        // Tables with nothing left cost one indexed lookup, so a step moves on until one deletes.
        let index = from
        let deletedDispatchIds: string[] = []
        for (; index < RUN_CHILD_PAGES.length; index++) {
          const page = RUN_CHILD_PAGES[index]!
          if (page.emptyCheck && !db.prepare(page.emptyCheck).get()) {
            continue
          }
          if (page.table === 'dispatch_contexts') {
            const rows = db
              .prepare('SELECT id FROM dispatch_contexts WHERE run_id = ?1 LIMIT ?2')
              .all(runId, page.rows)
            if (rows.length > 0) {
              deletedDispatchIds = rows.map((row) => String(row.id))
              const placeholders = deletedDispatchIds.map(() => '?').join(', ')
              // Delete worker -> federated -> dispatch atomically so partial retirement never orphans mappings.
              db.prepare(
                `DELETE FROM worker_dispatches WHERE dispatch_id IN (${placeholders})`
              ).run(...deletedDispatchIds)
              db.prepare(
                `DELETE FROM federated_dispatches WHERE dispatch_id IN (${placeholders})`
              ).run(...deletedDispatchIds)
              db.prepare(`DELETE FROM dispatch_contexts WHERE id IN (${placeholders})`).run(
                ...deletedDispatchIds
              )
              index = rows.length < page.rows ? index + 1 : index
              break
            }
            continue
          }
          const deleted = db.prepare(page.sql).run(runId, page.rows).changes
          if (deleted > 0 || page.emptyCheck !== null) {
            index = deleted < page.rows ? index + 1 : index
            break
          }
        }
        // A deleted row whose Run is gone, such as a remote attachment, leaves a record nothing reads.
        forgetUnownedRemovedWork(orchestrationDb, watermark)
        forgetRetiringRunWrites(orchestrationDb)
        return { next: index, deletedDispatchIds }
      })
      if (step === 'revalidate') {
        continue
      }
      if (!step) {
        return false
      }
      orchestrationDb.hasAnyDispatchContextsCache = undefined
      orchestrationDb.hasAnyRunBlueprintsCache = undefined
      if (step.deletedDispatchIds.length > 0) {
        orchestrationDb.workerDockSources.forgetDispatches(runId, step.deletedDispatchIds)
      }
      next = step.next
    }
    const commitRun = () =>
      runLifecycleWriteTransaction(db, 'orchestration_run_retention', () => {
        // Liveness was read before the lock; a party added since keeps the Run.
        if (
          anyPartyLive() ||
          anyPartySeenLive() ||
          isRetiringRunWritten(orchestrationDb) ||
          !isRetiredRun(db, runId) ||
          runParties(orchestrationDb, runId).some((party) => !parties.has(party))
        ) {
          return undefined
        }
        if (liveness.hasExternalHoldChange?.()) {
          return 'revalidate' as const
        }
        const dispatchIds = db
          .prepare(DISPATCH_IDS)
          .all(runId)
          .map((row) => String(row.id))
        const watermark = readRemovedWorkWatermark(db)
        for (const statement of RUN_DELETES) {
          db.prepare(statement).run(runId)
        }
        forgetUnownedRemovedWork(orchestrationDb, watermark)
        return dispatchIds
      })
    for (;;) {
      yield 'before-delete'
      const remainingDispatchIds = commitRun()
      if (remainingDispatchIds === 'revalidate') {
        continue
      }
      if (remainingDispatchIds) {
        orchestrationDb.hasAnyDispatchContextsCache = undefined
        orchestrationDb.hasAnyRunBlueprintsCache = undefined
        orchestrationDb.workerDockSources.forgetRun(runId, remainingDispatchIds)
        return true
      }
      return false
    }
  } finally {
    unwatchRetiringRun(orchestrationDb)
  }
}

/** Deletes one settled Run in a single call; maintenance steps `retireSettledRun` instead. */
export function deleteRetiredRun(
  orchestrationDb: OrchestrationDb,
  runId: string,
  liveness: RunPartyLiveness
): boolean {
  const steps = retireSettledRun(orchestrationDb, runId, liveness)
  for (;;) {
    const step = steps.next()
    if (step.done) {
      return step.value
    }
  }
}
