import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from './orchestration-db'

const base = {
  project: 'Atlas',
  title: 'Pricing page',
  objective: 'Ship the new pricing cards',
  acceptance: '',
  authority: '',
  state: 'proposed' as const,
  ownerDispatchId: null
}

function addDispatch(
  db: OrchestrationDb,
  id: string,
  status: string,
  extra: { creator?: string; note?: string; result?: string } = {}
): void {
  db.db
    .prepare('INSERT INTO tasks (id, spec, status, result) VALUES (?, ?, ?, ?)')
    .run(
      `task-${id}`,
      'spec',
      status === 'completed' ? 'completed' : 'dispatched',
      extra.result ?? null
    )
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, task_id, status, creator_dispatch_id, progress_note, progress_updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(id, `task-${id}`, status, extra.creator ?? null, extra.note ?? null)
}

describe('Persistant work store', () => {
  it('rejects stale updates and moves a session binding to the newest work', () => {
    const db = new OrchestrationDb(':memory:')
    const a = db.createPersistantWork(base)
    const b = db.createPersistantWork(base)
    db.bindPersistantWorkSession(a.id, 'session')
    db.bindPersistantWorkSession(b.id, 'session')
    expect(db.getPersistantWorkForSession('session')?.id).toBe(b.id)
    db.updatePersistantWork(a.id, 0, { state: 'active' })
    expect(() => db.updatePersistantWork(a.id, 0, { state: 'completed' })).toThrow(
      /revision conflict/
    )
    db.close()
  })

  it('keeps every worker a work started, and groups the board by what needs the person', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork(base)
    addDispatch(db, 'lead', 'dispatched', { note: 'Cards laid out' })
    addDispatch(db, 'second', 'completed', { result: 'Copy reviewed\nmore detail' })
    addDispatch(db, 'child', 'dispatched', { creator: 'lead' })
    db.linkPersistantWorkDispatch(work.id, 'lead')
    db.linkPersistantWorkDispatch(work.id, 'second')

    // The first worker stays the lead; a later one must not replace it.
    expect(db.getPersistantWork(work.id)).toMatchObject({
      ownerDispatchId: 'lead',
      state: 'active'
    })
    let [item] = db.getPersistantWorkBoard()
    expect(item!.workers).toEqual({ total: 3, running: 2, failed: 0 })
    expect(item!.group).toBe('running')

    db.db
      .prepare('INSERT INTO decision_gates (id, task_id, question, options) VALUES (?, ?, ?, ?)')
      .run('gate-1', 'task-child', 'Keep the team plan?', '["Keep","Drop"]')
    ;[item] = db.getPersistantWorkBoard()
    expect(item!.group).toBe('needs-you')
    expect(item!.decisions).toEqual([
      { id: 'gate-1', question: 'Keep the team plan?', options: ['Keep', 'Drop'] }
    ])

    db.db.prepare("UPDATE decision_gates SET status = 'resolved'").run()
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
    ;[item] = db.getPersistantWorkBoard()
    expect(item!.group).toBe('done')

    const current = db.getPersistantWork(work.id)!
    db.updatePersistantWork(work.id, current.revision, { state: 'archived' })
    expect(db.getPersistantWorkBoard()).toEqual([])
    db.close()
  })

  it('survives a runtime restart with its sessions and workers', () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-persistant-work-'))
    const path = join(directory, 'orchestration.sqlite')
    try {
      const first = new OrchestrationDb(path)
      const work = first.createPersistantWork(base)
      first.bindPersistantWorkSession(work.id, 'session-a')
      addDispatch(first, 'lead', 'dispatched')
      first.linkPersistantWorkDispatch(work.id, 'lead')
      first.close()

      const second = new OrchestrationDb(path)
      const [item] = second.getPersistantWorkBoard()
      expect(item).toMatchObject({
        sessionIds: ['session-a'],
        workers: { total: 1, running: 1, failed: 0 }
      })
      second.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('derives a management summary with actionable attention items', () => {
    const db = new OrchestrationDb(':memory:')
    const blocked = db.createPersistantWork({ ...base, title: 'Blocked work', state: 'blocked' })
    const failed = db.createPersistantWork({ ...base, title: 'Failed work', state: 'failed' })
    const running = db.createPersistantWork({ ...base, title: 'Running work', state: 'active' })
    addDispatch(db, 'failed-dispatch', 'failed')
    db.linkPersistantWorkDispatch(failed.id, 'failed-dispatch')
    const summary = db.getPersistantManagementSummary()
    expect(summary).toMatchObject({ total: 3, blocked: 1, failed: 1, running: 1 })
    expect(summary.topAttention.map((item) => item.reason)).toEqual(
      expect.arrayContaining(['blocked', 'failed'])
    )
    expect(db.getPersistantWorkForDispatch('failed-dispatch')?.id).toBe(failed.id)
    expect(db.getPersistantWorkForDispatch('missing')).toBeUndefined()
    void blocked
    void running
    db.close()
  })

  it('does not mark work complete without settled evidence', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork(base)
    expect(() => db.updatePersistantWork(work.id, work.revision, { state: 'completed' })).toThrow(
      /without execution evidence/
    )
    addDispatch(db, 'running', 'dispatched')
    db.linkPersistantWorkDispatch(work.id, 'running')
    const active = db.getPersistantWork(work.id)!
    expect(() =>
      db.updatePersistantWork(active.id, active.revision, { state: 'completed' })
    ).toThrow(/still running/)
    db.db.prepare("UPDATE dispatch_contexts SET status='completed'").run()
    const settled = db.getPersistantWork(work.id)!
    expect(
      db.updatePersistantWork(settled.id, settled.revision, { state: 'completed' }).state
    ).toBe('completed')
    db.close()
  })

  it('requires an independent review when acceptance asks for one', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      ...base,
      acceptance: 'Tests pass and an independent review is recorded'
    })
    addDispatch(db, 'lead', 'completed')
    db.linkPersistantWorkDispatch(work.id, 'lead')
    const settled = db.getPersistantWork(work.id)!
    expect(() =>
      db.updatePersistantWork(settled.id, settled.revision, { state: 'completed' })
    ).toThrow(/independent review/)
    db.db
      .prepare(
        "INSERT INTO worker_dispatches (dispatch_id, state, start_options) VALUES ('lead', 'succeeded', '{\"reviewBeforeDone\":true}')"
      )
      .run()
    const reviewed = db.getPersistantWork(work.id)!
    expect(
      db.updatePersistantWork(reviewed.id, reviewed.revision, { state: 'completed' }).state
    ).toBe('completed')
    db.close()
  })

  it('persists authority refusal evidence with the work', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork(base)
    db.recordPersistantAuthorityEvent({
      workId: work.id,
      action: 'git push',
      reason: 'Work authority forbids publication',
      requestedBy: 'session-a'
    })
    expect(db.getPersistantWorkEvidence(work.id).authorityEvents).toMatchObject([
      { action: 'git push', requestedBy: 'session-a' }
    ])
    db.close()
  })
})
