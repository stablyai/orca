// Perf contract: warm appends must retain bounded hash checkpoints as the saved history grows.
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { PROFILE_STATE_DOCUMENT_VERSION } from '../database/profile-state-database-schema'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { withProfileStateWriteTransaction } from '../database/profile-state-write-transaction'
import { importProfileStateJson } from '../documents/profile-state-documents'
import { forgetCommittedProfileStateDomains } from '../documents/profile-state-patched-domains'
import { PROFILE_STATE_AUTOMATION_RUNS_TABLE } from './profile-state-automation-runs-model'
import {
  applyProfileStateAutomationRunsPatch,
  prepareProfileStateAutomationRunsPatch,
  rememberCommittedAutomationRunsCheckpoints
} from './profile-state-automation-runs-patch'
import { serializeAutomationRunsPatch } from './profile-state-automation-runs-patch-codec'
import { readProfileStateAutomationRunsDocument } from './profile-state-automation-runs-reader'
import { buildRuns, makeTempDir } from './profile-state-automation-runs.test-fixture'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

afterEach(() => {
  forgetCommittedProfileStateDomains()
})

describe('automation run commit serialization performance contract', () => {
  // Seeding 10k + 16.35k + 100k SQLite fixtures and validating 800 warm appends can exceed the default timeout on CI.
  it('bounds retained hash checkpoints across sustained consecutive warm appends at N=10k and 10N=100k', () => {
    const appendCases: readonly [string, number, number][] = [
      ['10k+350', 10_000, 350],
      ['stride-boundary-16350+100', 16_350, 100],
      ['100k+350', 100_000, 350]
    ]
    for (const [label, initialCount, appendCount] of appendCases) {
      const dir = makeTempDir(`orca-auto-runs-checkpoints-${initialCount}-`)
      const { db } = openProfileStateDatabase(join(dir, 'profile-state.db'), `cp-${initialCount}`)
      try {
        const seedRuns = buildRuns(initialCount, 'auto-0', 64)
        importProfileStateJson(db, JSON.stringify({ automationRuns: seedRuns }), {
          now: () => 1_700_000_000_000
        })
        let revision = readProfileStateRevision(db)
        let maxCheckpoints = 0
        let totalCheckpointRefs = 0
        for (let step = 0; step < appendCount; step++) {
          const nextIndex = initialCount + step
          const ts = 1_700_000_001_000 + step
          const [appended] = buildRuns(1, 'auto-0', 64)
          appended!.id = `run-${nextIndex}`
          appended!.runNumber = nextIndex + 1
          const patch = serializeAutomationRunsPatch({
            deletes: [],
            updates: [],
            appends: [appended!]
          })
          const committed = withProfileStateWriteTransaction(db, () => {
            const prepared = prepareProfileStateAutomationRunsPatch(
              db,
              patch,
              PROFILE_STATE_DOCUMENT_VERSION,
              () => ts,
              revision
            )
            expect(prepared.changed, `${label} step ${step}`).toBe(true)
            maxCheckpoints = Math.max(maxCheckpoints, prepared.checkpoints.length)
            totalCheckpointRefs += prepared.checkpoints.length
            revision += 1
            const nextCommitted = applyProfileStateAutomationRunsPatch(db, prepared, revision, ts)
            db.prepare('INSERT OR REPLACE INTO profile_state_meta (key, value) VALUES (?, ?)').run(
              'revision',
              String(revision)
            )
            return nextCommitted
          })
          rememberCommittedAutomationRunsCheckpoints(db, committed)
        }
        // At most MAX_CHECKPOINTS (256) stride-aligned checkpoints plus 1 trailing checkpoint.
        expect(maxCheckpoints, label).toBeLessThanOrEqual(257)
        expect(totalCheckpointRefs, label).toBeLessThanOrEqual(257 * appendCount)
        const validated = readProfileStateAutomationRunsDocument(db, revision, 'validated')
        expect(validated, label).not.toBeNull()
        expect(validated, label).not.toBeUndefined()
        const countRow: unknown = db
          .prepare(`SELECT COUNT(*) AS count FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}`)
          .get()
        expect(isPlainRecord(countRow) ? countRow.count : -1, label).toBe(
          initialCount + appendCount
        )
      } finally {
        db.close()
      }
    }
  }, 60_000)
})
