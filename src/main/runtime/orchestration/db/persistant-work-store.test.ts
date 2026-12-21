import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from './orchestration-db'
import {
  persistentWorkBusy,
  resetPersistentWorkActivityForTests
} from '../../persistant/persistent-work-activity'

describe('Persistant work store', () => {
  it('persists one work across arbitrary sessions and rejects stale updates', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      project: 'OpenYards',
      title: '商业化重构',
      objective: '形成可决策方案',
      acceptance: '方案包含依据和风险',
      authority: '允许调研，不允许发布',
      state: 'active',
      ownerDispatchId: null
    })
    db.bindPersistantWorkSession(work.id, 'session-a')
    db.bindPersistantWorkSession(work.id, 'session-b')
    expect(db.getPersistantWorkForSession('session-a')?.id).toBe(work.id)
    expect(db.getPersistantWorkForSession('session-b')?.objective).toBe('形成可决策方案')
    const next = db.updatePersistantWork(work.id, 0, { state: 'review' })
    expect(next.revision).toBe(1)
    expect(() => db.updatePersistantWork(work.id, 0, { state: 'completed' })).toThrow(
      /revision conflict/
    )
    db.close()
  })
  it('moves a session binding atomically and keeps work records separate', () => {
    const db = new OrchestrationDb(':memory:')
    const input = {
      project: null,
      title: '想法',
      objective: '探索',
      acceptance: '记录假设',
      authority: '讨论',
      state: 'proposed' as const,
      ownerDispatchId: null
    }
    const a = db.createPersistantWork(input)
    const b = db.createPersistantWork(input)
    db.bindPersistantWorkSession(a.id, 'same-session')
    db.bindPersistantWorkSession(b.id, 'same-session')
    expect(db.getPersistantWorkForSession('same-session')?.id).toBe(b.id)
    expect(db.listPersistantWorks()).toHaveLength(2)
    db.close()
  })

  it('survives a runtime restart and lets a second session resume by Work ID', () => {
    resetPersistentWorkActivityForTests()
    const directory = mkdtempSync(join(tmpdir(), 'orca-persistant-work-'))
    const databasePath = join(directory, 'orchestration.sqlite')
    try {
      const firstRuntime = new OrchestrationDb(databasePath)
      const created = firstRuntime.createPersistantWork({
        project: 'OpenYards',
        title: '跨会话恢复',
        objective: '让另一个会话接管查询',
        acceptance: '能查到负责人和当前状态',
        authority: '允许执行分析，不允许发布',
        state: 'proposed',
        ownerDispatchId: null
      })
      firstRuntime.bindPersistantWorkSession(created.id, 'session-a')
      const active = firstRuntime.updatePersistantWork(created.id, 0, {
        state: 'active',
        ownerDispatchId: 'dispatch:worker-1'
      })
      firstRuntime.close()

      const resumedRuntime = new OrchestrationDb(databasePath)
      expect(persistentWorkBusy()).toBe(true)
      expect(resumedRuntime.getPersistantWork(created.id)).toMatchObject({
        id: created.id,
        state: 'active',
        ownerDispatchId: 'dispatch:worker-1',
        revision: active.revision
      })
      resumedRuntime.bindPersistantWorkSession(created.id, 'session-b')
      expect(resumedRuntime.getPersistantWorkForSession('session-b')).toMatchObject({
        id: created.id,
        objective: '让另一个会话接管查询'
      })
      const reviewed = resumedRuntime.updatePersistantWork(created.id, active.revision, {
        state: 'review'
      })
      expect(reviewed.state).toBe('review')
      expect(() =>
        resumedRuntime.updatePersistantWork(created.id, active.revision, { state: 'completed' })
      ).toThrow(/revision conflict/)
      resumedRuntime.close()
      resetPersistentWorkActivityForTests()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
