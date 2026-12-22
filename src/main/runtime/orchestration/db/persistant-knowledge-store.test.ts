import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration-db'

describe('Persistant knowledge store', () => {
  it('shares global knowledge while keeping project knowledge scoped', () => {
    const db = new OrchestrationDb(':memory:')
    db.createPersistantKnowledge({
      scope: 'shared',
      project: null,
      kind: 'rule',
      title: 'Keep changes small',
      body: 'Prefer the smallest safe change.',
      source: 'session-a'
    })
    db.createPersistantKnowledge({
      scope: 'project',
      project: 'OpenYards',
      kind: 'lesson',
      title: 'Pricing cache',
      body: 'Invalidate after plan changes.',
      source: 'session-b'
    })
    expect(db.listPersistantKnowledge('OpenYards')).toHaveLength(2)
    expect(db.listPersistantKnowledge('Other')).toHaveLength(1)
    db.close()
  })

  it('rejects stale edits', () => {
    const db = new OrchestrationDb(':memory:')
    const knowledge = db.createPersistantKnowledge({
      scope: 'shared',
      project: null,
      kind: 'preference',
      title: 'Style',
      body: 'Concise',
      source: null
    })
    const next = db.updatePersistantKnowledge(knowledge.id, 0, { body: 'Concise and explicit' })
    expect(next.revision).toBe(1)
    expect(() => db.updatePersistantKnowledge(knowledge.id, 0, { body: 'stale' })).toThrow(
      /revision conflict/
    )
    db.close()
  })

  it('archives explicitly and keeps archived history queryable', () => {
    const db = new OrchestrationDb(':memory:')
    const knowledge = db.createPersistantKnowledge({
      scope: 'project',
      project: 'OpenYards',
      kind: 'decision',
      title: 'Old pricing choice',
      body: 'Replaced after review.',
      source: 'session-c'
    })
    const archived = db.archivePersistantKnowledge(knowledge.id, 0)
    expect(archived.archivedAt).toBeTruthy()
    expect(db.listPersistantKnowledge('OpenYards')).toHaveLength(0)
    expect(db.listPersistantKnowledge('OpenYards', true)).toHaveLength(1)
    db.close()
  })

  it('archives knowledge without deleting its history', () => {
    const db = new OrchestrationDb(':memory:')
    const knowledge = db.createPersistantKnowledge({
      scope: 'project',
      project: 'OpenYards',
      kind: 'decision',
      title: 'Old decision',
      body: 'Superseded',
      source: null
    })
    const archived = db.archivePersistantKnowledge(knowledge.id, knowledge.revision)
    expect(archived.archivedAt).not.toBeNull()
    expect(db.listPersistantKnowledge('OpenYards')).toHaveLength(0)
    expect(db.listPersistantKnowledge('OpenYards', true)).toHaveLength(1)
    db.close()
  })
})
