import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  foldFinishedPeaks,
  notePeak,
  observedRamMib,
  usageKind,
  USAGE_RUNS_KEPT
} from '../db/hosts/work-usage-store'
import { startNeeds } from './host-start-needs'

describe('startNeeds from observed usage', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => db.close())

  function finishRuns(kind: string, peaks: number[]): void {
    peaks.forEach((peak, i) => notePeak(db, `${kind}-${i}`, kind, peak))
    foldFinishedPeaks(db, new Set())
  }

  it('sizes an unsized agent start by the p80 peak of its kind, never an explicit one', () => {
    const kind = usageKind('claude', 'agent')
    finishRuns(kind, [1000, 2000, 3000, 4000, 5000])
    const observed = (k: string): number | null => observedRamMib(db, k)
    const sized = startNeeds({ agent: 'claude' }, observed).needs
    expect(sized).toMatchObject({ profile: 'agent', ramMib: 4000 })
    expect(startNeeds({ agent: 'claude', ramMib: 2048 }, observed).needs.ramMib).toBe(2048)
    expect(startNeeds({ agent: 'claude', profile: 'agent' }, observed).needs.ramMib).toBe(1536)
    expect(startNeeds({ agent: 'codex' }, observed).needs.ramMib).toBe(1536)
    // A host's claims cannot push an estimate past 4x the profile default.
    finishRuns(usageKind('codex', 'agent'), [60_000, 60_000, 60_000])
    expect(startNeeds({ agent: 'codex' }, observed).needs.ramMib).toBe(6144)
  })

  it('keeps the profile default until enough runs finished, and only the last runs', () => {
    const kind = usageKind('claude', 'agent')
    finishRuns(kind, [9000, 9000])
    expect(observedRamMib(db, kind)).toBeNull()
    notePeak(db, 'running', kind, 100)
    notePeak(db, 'running', kind, 50)
    foldFinishedPeaks(db, new Set(['running']))
    expect(observedRamMib(db, kind)).toBeNull()
    finishRuns(
      kind,
      Array.from({ length: USAGE_RUNS_KEPT }, () => 800)
    )
    expect(observedRamMib(db, kind)).toBe(800)
  })
})
