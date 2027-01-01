import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { WorkerFallbackTrigger } from '#shared/orchestration/workers/worker-agent-fallback'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { OrchestrationStore } from '../orchestration-store'
import { settleWorkerRestUnreported } from './worker-presence-store'

/** One row per worker Orca began to replace whose creator has not been told how that went. Created with
 *  the tables on open, so no version step is needed; an older build leaves it alone. */
export const WORKER_FALLBACK_RESULT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_fallback_results (
  dispatch_id          TEXT PRIMARY KEY,
  result               TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_dispatch_contexts_delete_fallback_result
  AFTER DELETE ON dispatch_contexts
BEGIN
  DELETE FROM worker_fallback_results WHERE dispatch_id = OLD.id;
END;
`

const TRIGGERS = [
  'usage-limit',
  'sign-in',
  'start-failed',
  'crashed',
  'hung',
  'provider-unavailable'
] as const satisfies readonly WorkerFallbackTrigger[]

const Outcome = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('moved'),
      agent: z.string(),
      dispatchId: z.string().optional(),
      refusals: z.array(z.string())
    }),
    z.object({
      kind: z.literal('failed'),
      refusals: z.array(z.string()),
      /** The fallback start that became the Task's latest attempt. */
      attempt: z
        .object({ id: z.string(), failed: z.boolean(), circuitBroken: z.literal(true).optional() })
        .optional()
    }),
    z.object({ kind: z.literal('helpers'), running: z.array(z.string()) }),
    /** Orca restarted in the middle of the move. */
    z.object({ kind: z.literal('cut') })
  ])
)

const Result = lazyZodSchema(() =>
  z.object({
    from: z.string(),
    fromAgent: z.string().nullable(),
    trigger: z.enum(TRIGGERS),
    /** The worker had already ended, so Orca stopped nothing. */
    ended: z.boolean(),
    /** Someone else stopped the worker meanwhile, so nothing was to start in its place. */
    cancelled: z.literal(true).optional(),
    /** Absent while the move runs. */
    outcome: Outcome.optional()
  })
)

export type WorkerFallbackOutcome = z.infer<typeof Outcome>
export type WorkerFallbackResult = z.infer<typeof Result>

export class WorkerFallbackResultStore extends OrchestrationStore {
  save(dispatchId: string, result: WorkerFallbackResult): void {
    this.db
      .prepare('INSERT OR REPLACE INTO worker_fallback_results (dispatch_id, result) VALUES (?, ?)')
      .run(dispatchId, JSON.stringify(result))
  }

  /** Adds to a result still owed; one a reset removed stays gone. */
  update(dispatchId: string, patch: Pick<WorkerFallbackResult, 'cancelled' | 'outcome'>): void {
    this.db
      .prepare(
        'UPDATE worker_fallback_results SET result = json_patch(result, ?) WHERE dispatch_id = ?'
      )
      .run(JSON.stringify(patch), dispatchId)
  }

  clear(dispatchId: string): void {
    this.db.prepare('DELETE FROM worker_fallback_results WHERE dispatch_id = ?').run(dispatchId)
  }

  /** Commits the result's mail with the end of everything owed about that stop. `mail` is true once the
   *  mail exists. */
  settleWith(dispatchId: string, mail: () => boolean): boolean {
    return runLifecycleWriteTransaction(this.db, 'worker_fallback_result', () => {
      if (!mail()) {
        return false
      }
      settleWorkerRestUnreported(this.orchestration, dispatchId)
      this.clear(dispatchId)
      return true
    })
  }

  list(): { dispatchId: string; result: WorkerFallbackResult }[] {
    return this.db
      .prepare('SELECT dispatch_id, result FROM worker_fallback_results')
      .all()
      .flatMap((row) => {
        const result = parseResult(row.result)
        return typeof row.dispatch_id === 'string' && result
          ? [{ dispatchId: row.dispatch_id, result }]
          : []
      })
  }

  /** The Dispatches started as a retry of this one, with their start options. */
  listRetries(
    dispatchId: string
  ): { id: string; status: string; state: string; startOptions: string }[] {
    return this.db
      .prepare(
        `SELECT d.id, d.status, w.state, w.start_options
           FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id
          WHERE d.retry_of_dispatch_id = ?`
      )
      .all(dispatchId)
      .map((row) => ({
        id: String(row.id),
        status: String(row.status),
        state: String(row.state),
        startOptions: String(row.start_options)
      }))
  }
}

function parseResult(raw: unknown): WorkerFallbackResult | undefined {
  try {
    return Result.safeParse(JSON.parse(String(raw))).data
  } catch {
    return undefined
  }
}
