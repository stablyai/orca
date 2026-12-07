import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { refuseWorkerNameInUse, type WorkerNameClaim } from './worker-name-claim'

const open: OrchestrationDb[] = []
afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

function newDb(): { db: OrchestrationDb; runId: string } {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  const run = db.createRun({ objective: 'o', coordinatorHandle: null, coordinatorPaneKey: null })
  return { db, runId: run.id }
}

function start(
  { db, runId }: { db: OrchestrationDb; runId: string },
  claim: WorkerNameClaim,
  allowDuplicate = false
) {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: `work on ${claim.name}`,
    taskRunId: runId,
    startOptions: { name: claim.name, repoId: claim.repoId },
    ...(allowDuplicate ? {} : { nameClaim: claim })
  })
}

const CLAIM = { name: 'billing-audit', repoId: 'repo_a' }

/** A start recorded before start options stored repoId, or one placed on a paired server. */
function legacyStart(
  { db, runId }: { db: OrchestrationDb; runId: string },
  startOptions: Record<string, unknown>
) {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'earlier work',
    taskRunId: runId,
    startOptions: { name: CLAIM.name, worktree: 'new-top-level', ...startOptions }
  })
}

describe('worker name claim', () => {
  it('refuses a second start for a name whose worker is still starting, naming that worker', () => {
    const ctx = newDb()
    const first = start(ctx, CLAIM)
    expect(() => start(ctx, CLAIM)).toThrow(
      expect.objectContaining({
        code: 'worker_name_in_use',
        message: `billing-audit already has worker ${first.dispatch.id} in starting; pass --allow-duplicate to start another. No effects were applied.`
      })
    )
    expect(ctx.db.db.prepare('SELECT COUNT(*) AS n FROM worker_dispatches').get()).toEqual({ n: 1 })
  })

  it('starts a duplicate when asked, and a name in another repo', () => {
    const ctx = newDb()
    start(ctx, CLAIM)
    expect(() => start(ctx, CLAIM, true)).not.toThrow()
    expect(() => start(ctx, { ...CLAIM, repoId: 'repo_b' })).not.toThrow()
  })

  it('frees the name once the earlier worker has finished', () => {
    const ctx = newDb()
    const first = start(ctx, CLAIM)
    ctx.db.failWorkerStart(first.dispatch.id, 'agent_readiness', 'timed out')
    expect(() => start(ctx, CLAIM)).not.toThrow()
  })

  it('lets only one of two starts that both passed the early check create its worker', () => {
    const ctx = newDb()
    // Both callers clear the pre-check before either inserts, as two calls awaiting placement do.
    refuseWorkerNameInUse(ctx.db, CLAIM)
    refuseWorkerNameInUse(ctx.db, CLAIM)
    const results = [() => start(ctx, CLAIM), () => start(ctx, CLAIM)].map((attempt) => {
      try {
        return attempt().dispatch.id
      } catch (error) {
        return error instanceof OrchestrationError ? error.code : error
      }
    })
    expect(results.filter((result) => result === 'worker_name_in_use')).toHaveLength(1)
  })

  it('counts an unfinished start recorded without repoId while its worktree is not created yet', () => {
    const ctx = newDb()
    const legacy = legacyStart(ctx, {})
    expect(() => start(ctx, CLAIM)).toThrow(
      expect.objectContaining({
        code: 'worker_name_in_use',
        data: expect.objectContaining({ dispatchId: legacy.dispatch.id })
      })
    )
  })

  it('reads the repo of a start recorded without repoId from its created worktree', () => {
    const ctx = newDb()
    const legacy = legacyStart(ctx, {})
    ctx.db.recordWorkerStage({
      dispatchId: legacy.dispatch.id,
      stage: 'worktree_created',
      worktreeId: 'repo_b::/work/billing-audit'
    })
    expect(() => start(ctx, CLAIM)).not.toThrow()
    expect(() => start(ctx, { ...CLAIM, repoId: 'repo_b' })).toThrow(
      expect.objectContaining({ code: 'worker_name_in_use' })
    )
  })

  it('does not count a worker on a paired server or one that reused a worktree', () => {
    const ctx = newDb()
    legacyStart(ctx, { on: 'env_paired' })
    legacyStart(ctx, { worktree: 'id:repo_a::/work/billing-audit' })
    expect(() => start(ctx, CLAIM)).not.toThrow()
  })
})
