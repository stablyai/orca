import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { getHostPool, pinLegacyPoolLimits, writeHostPool } from './host-pool-store'

const LEGACY = {
  repoPath: '/srv/infra',
  recipeId: 'k8s-sandbox',
  maxMembers: 4,
  idleSuspendSeconds: 900,
  accepts: ['light', 'heavy'],
  labels: {},
  trust: 'none',
  recipeFingerprint: 'f'
}

describe('host pool worker limits', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    db.close()
  })

  const saveLegacy = (name: string, memberMaxWorkers: number) =>
    db.db
      .prepare('INSERT INTO host_pools (name, config) VALUES (?, ?)')
      .run(name, JSON.stringify({ ...LEGACY, memberMaxWorkers }))

  it('reads the old default of 1 as no limit, and keeps any other number the owner set', () => {
    saveLegacy('defaulted', 1)
    saveLegacy('chosen', 3)
    expect(getHostPool(db, 'defaulted')?.memberMaxWorkers).toBeNull()
    expect(getHostPool(db, 'chosen')?.memberMaxWorkers).toBe(3)
    expect(pinLegacyPoolLimits(db).map((p) => p.name)).toEqual(['chosen', 'defaulted'])
    // Pinned once: a later explicit 1 is the owner's and stays.
    writeHostPool(db, { ...getHostPool(db, 'defaulted')!, memberMaxWorkers: 1 })
    expect(pinLegacyPoolLimits(db)).toEqual([])
    expect(getHostPool(db, 'defaulted')?.memberMaxWorkers).toBe(1)
  })

  it('keeps a limit of 1 saved since limits are opt-in, and no limit as none', () => {
    saveLegacy('ci-pool', 3)
    const pool = getHostPool(db, 'ci-pool')!
    writeHostPool(db, { ...pool, memberMaxWorkers: 1 })
    expect(getHostPool(db, 'ci-pool')?.memberMaxWorkers).toBe(1)
    writeHostPool(db, { ...pool, memberMaxWorkers: null })
    expect(getHostPool(db, 'ci-pool')?.memberMaxWorkers).toBeNull()
  })
})
