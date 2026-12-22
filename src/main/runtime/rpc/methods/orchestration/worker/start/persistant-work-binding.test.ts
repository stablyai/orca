import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { assertPersistantWorkAuthority, resolvePersistantWorkId } from './persistant-work-binding'

describe('Persistant work binding guards', () => {
  it('denies a publication action from a worker task when Work authority forbids it', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      project: 'Atlas',
      title: 'Prepare release',
      objective: 'Prepare the release notes',
      acceptance: 'Review the notes locally',
      authority: 'Do not publish, deploy, or push anything',
      state: 'active',
      ownerDispatchId: null
    })

    expect(() =>
      assertPersistantWorkAuthority(db, work.id, 'Please run git push origin main', 'session-a')
    ).toThrow(/authority forbids publication or deployment/i)

    expect(db.getPersistantWorkEvidence(work.id).authorityEvents).toMatchObject([
      { action: 'git push', requestedBy: 'session-a' }
    ])
    db.close()
  })

  it('allows ordinary worker text under the same authority', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      project: 'Atlas',
      title: 'Prepare release',
      objective: 'Prepare the release notes',
      acceptance: '',
      authority: 'Do not publish or deploy',
      state: 'active',
      ownerDispatchId: null
    })

    expect(() =>
      assertPersistantWorkAuthority(db, work.id, 'Draft the release notes and run tests', null)
    ).not.toThrow()
    expect(db.getPersistantWorkEvidence(work.id).authorityEvents).toEqual([])
    db.close()
  })

  it('inherits Work ownership for a retry when the caller has no session', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      project: 'Atlas',
      title: 'Retry safely',
      objective: 'Keep retry evidence together',
      acceptance: '',
      authority: '',
      state: 'active',
      ownerDispatchId: null
    })
    db.db
      .prepare('INSERT INTO tasks (id, spec, status) VALUES (?, ?, ?)')
      .run('task-retry', 'Run checks again', 'dispatched')
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, status, progress_updated_at)
         VALUES (?, ?, 'failed', datetime('now'))`
      )
      .run('dispatch-original', 'task-retry')
    db.linkPersistantWorkDispatch(work.id, 'dispatch-original')

    expect(resolvePersistantWorkId(db, undefined, 'dispatch-original', undefined)).toBe(work.id)
    db.close()
  })
})
