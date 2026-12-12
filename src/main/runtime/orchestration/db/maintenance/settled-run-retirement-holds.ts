// Post-scan, 64-row paged external dispatch hold checks and revision revalidation for Run retirement.
import type { OrchestrationDb } from '../orchestration-db'
import type { RetireSettledRunStep, RunPartyLiveness } from './settled-run-retirement'

export type BotItemDispatchHoldsReader = {
  readHeldDispatches(dispatchIds: readonly string[]): Promise<ReadonlySet<string> | 'unverified'>
  writeRevision?: () => number
}

const HOLD_PAGE_ROWS = 64
const MAX_REVALIDATIONS = 3
const DISPATCH_PAGE_SQL = `SELECT rowid AS cursor, id FROM dispatch_contexts
  WHERE run_id = ?1 AND rowid > ?2 ORDER BY rowid LIMIT ?3`

async function checkRunDispatchesUnheld(
  db: OrchestrationDb['db'],
  runId: string,
  holds: BotItemDispatchHoldsReader,
  slice: <T>(step: () => T) => Promise<T | undefined>,
  isStopped: () => boolean
): Promise<{ status: 'ok'; revision: number | undefined } | { status: 'held' | 'stopped' }> {
  try {
    for (let attempt = 0; attempt < MAX_REVALIDATIONS; attempt++) {
      const revBefore = holds.writeRevision?.()
      for (let after = 0; ;) {
        const from = after
        const rows = await slice(() =>
          db.prepare(DISPATCH_PAGE_SQL).all(runId, from, HOLD_PAGE_ROWS)
        )
        if (rows === undefined) {
          return { status: 'stopped' }
        }
        if (rows.length > 0) {
          const res = await holds.readHeldDispatches(rows.map((r) => String(r.id)))
          if (isStopped()) {
            return { status: 'stopped' }
          }
          if (res === 'unverified' || res.size > 0) {
            return { status: 'held' }
          }
        }
        if (rows.length < HOLD_PAGE_ROWS) {
          break
        }
        after = Number(rows.at(-1)!.cursor)
      }
      if (revBefore === undefined || holds.writeRevision?.() === revBefore) {
        return { status: 'ok', revision: revBefore }
      }
    }
    return { status: 'held' }
  } catch (error) {
    console.warn('[orchestration] settled Run hold check failed', { runId, error })
    return { status: 'held' }
  }
}

/** Steps one Run's retirement, paging external dispatch hold checks only after scan approval and revalidating on revision bumps. */
export async function retireSettledRunWithHolds(args: {
  db: OrchestrationDb
  runId: string
  liveness: RunPartyLiveness
  startSteps: (liveness: RunPartyLiveness) => Generator<RetireSettledRunStep, boolean>
  holds?: BotItemDispatchHoldsReader
  slice: <T>(step: () => T) => Promise<T | undefined>
  isStopped: () => boolean
}): Promise<'retired' | 'skipped' | 'stopped'> {
  const { db, runId, holds, slice, isStopped } = args
  let checkedRev: number | undefined
  let verified = false
  let revalidations = 0
  const changed = () => {
    if (checkedRev === undefined) {
      return false
    }
    try {
      return holds?.writeRevision?.() !== checkedRev
    } catch {
      return true
    }
  }
  const steps = args.startSteps(
    holds ? { ...args.liveness, hasExternalHoldChange: changed } : args.liveness
  )
  const close = () => {
    try {
      steps.return(false)
    } catch {
      // Closed DB already dropped its watch.
    }
  }
  try {
    for (;;) {
      const step = await slice(() => {
        try {
          return steps.next()
        } catch (error) {
          console.warn('[orchestration] settled Run retention failed', { runId, error })
          return { done: true as const, value: false }
        }
      })
      if (step === undefined) {
        return 'stopped'
      }
      if (step.done) {
        return step.value ? 'retired' : 'skipped'
      }
      if (step.value === 'before-delete' && holds && (!verified || changed())) {
        if (verified && ++revalidations > MAX_REVALIDATIONS) {
          return 'skipped'
        }
        const check = await checkRunDispatchesUnheld(db.db, runId, holds, slice, isStopped)
        if (check.status !== 'ok') {
          return check.status === 'stopped' ? 'stopped' : 'skipped'
        }
        checkedRev = check.revision
        verified = true
      }
    }
  } finally {
    close()
  }
}
