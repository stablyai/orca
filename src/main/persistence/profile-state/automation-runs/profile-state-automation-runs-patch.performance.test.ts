// Perf contract: automation commits (finish, usage update, cancel) previously re-serialized the
// entire retained automationRuns history on Electron main whenever cold, after restart, or after
// 5 idle minutes (~86 MB / 42 ms at 10k runs x 8 KiB, ~72 MB / 119 ms at 100k runs). Commits must
// stringify and send only the changed run(s) keyed by run id, bounded and independent of N.

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createAutomationRunWriter } from '../../../automations/run-history/run-writer'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { DelayedAuthority } from '../../loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { Store } from '../../loading-store/store'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { forgetCommittedProfileStateDomains } from '../documents/profile-state-patched-domains'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import {
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from './profile-state-automation-runs-model'
import { readProfileStateAutomationRunsDocument } from './profile-state-automation-runs-reader'
import { buildRuns, makeTempDir } from './profile-state-automation-runs.test-fixture'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

afterEach(() => {
  vi.restoreAllMocks()
  forgetCommittedProfileStateDomains()
})

function isSyntheticRunRecord(value: unknown): boolean {
  return isPlainRecord(value) && typeof value.id === 'string' && value.id.startsWith('run-')
}

function isSyntheticRunArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && isSyntheticRunRecord(value[0])
}

function readTotalChanges(db: NonNullable<ProfileStateSqliteAuthority['openDatabase']>): number {
  const row: unknown = db.prepare('SELECT total_changes() AS count').get()
  return isPlainRecord(row) && typeof row.count === 'number' ? row.count : -1
}

async function measureCommitsAtScale(count: number, outputBytes: number) {
  const dir = makeTempDir(`orca-auto-runs-scale-${count}-`)
  installFakeAppEnvironment({ getPath: () => dir })
  const dbPath = join(dir, 'profile-state.db')
  const dataFile = join(dir, 'orca-data.json')
  const profileId = `scale-${count}`

  const baseFixture = buildProfileStateCutoverFixture(dir)
  const automation = baseFixture.automations[0]!
  // Use 100 runs per synthetic automation so startup retention keeps all N runs untouched.
  const automations = Array.from({ length: Math.ceil(count / 100) }, (_, idx) => ({
    ...automation,
    id: `auto-${idx}`,
    name: `Auto ${idx}`
  }))
  const runs = buildRuns(count, 'auto-0', outputBytes)
  for (let i = 0; i < count; i++) {
    runs[i]!.automationId = `auto-${Math.floor(i / 100)}`
    runs[i]!.runNumber = (i % 100) + 1
  }
  // The post-idle commit fails this run, and a run that already ended would ignore it.
  runs[count - 2]!.status = 'dispatched'

  // Seed SQLite with the full history, then close to simulate a fresh restart.
  const seeder = new ProfileStateSqliteAuthority(dbPath, profileId)
  seeder.writeSerializedState(
    Buffer.from(JSON.stringify({ ...baseFixture, automations, automationRuns: runs }))
  )
  seeder.close()
  forgetCommittedProfileStateDomains()

  // Cold restart: open fresh authority + Store.
  const inner = new ProfileStateSqliteAuthority(dbPath, profileId)
  const initialState = inner.readInitialState()
  const parsed = initialState.takeParsedState?.()
  const authority = new DelayedAuthority(inner)
  const store = new Store({
    dataFile,
    profileStateAuthority: authority,
    initialAuthorityState: {
      authority,
      takeParsedState: () => parsed
    }
  })
  const runWriter = createAutomationRunWriter(store, null)

  const measureCommit = async (runId: string, error: string, forgetIdle: boolean) => {
    if (forgetIdle) {
      forgetCommittedProfileStateDomains()
    }
    authority.captures.length = 0
    authority.automationRunPatchCaptures.length = 0
    const changesBefore = inner.openDatabase ? readTotalChanges(inner.openDatabase) : 0

    let stringifiedRunBytes = 0
    let stringifiedRunCalls = 0
    const spy = vi.spyOn(JSON, 'stringify')
    try {
      await runWriter.updateRun({ runId, status: 'dispatch_failed', error })
      for (let i = 0; i < spy.mock.calls.length; i++) {
        const value: unknown = spy.mock.calls[i]?.[0]
        const result = spy.mock.results[i]
        const out: unknown = result?.type === 'return' ? result.value : undefined
        if (
          typeof out === 'string' &&
          (isSyntheticRunArray(value) || isSyntheticRunRecord(value))
        ) {
          stringifiedRunCalls += 1
          stringifiedRunBytes += Buffer.byteLength(out, 'utf8')
        }
      }
    } finally {
      spy.mockRestore()
    }

    const changesAfter = inner.openDatabase ? readTotalChanges(inner.openDatabase) : 0
    const revisionAfter = readProfileStateRevision(inner.openDatabase!)
    const updatedRunRow = inner
      .openDatabase!.prepare(
        `SELECT COUNT(*) AS count FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE revision = ?`
      )
      .get(revisionAfter)
    const updatedRunRows =
      isPlainRecord(updatedRunRow) && typeof updatedRunRow.count === 'number'
        ? updatedRunRow.count
        : -1
    return {
      stringifiedRunCalls,
      stringifiedRunBytes,
      wholeAutomationDomains: authority.captures.flat().filter((c) => c.domain === 'automationRuns')
        .length,
      patchUpdateIds: authority.automationRunPatchCaptures.flatMap((p) =>
        p.updates.map((u) => u.id)
      ),
      updatedRunRows,
      sqliteRowChanges: changesAfter - changesBefore
    }
  }

  try {
    const cold = await measureCommit(`run-${count - 1}`, 'cancelled-cold', false)
    const postIdle = await measureCommit(`run-${count - 2}`, 'cancelled-post-idle', true)

    // Verify stored rows and aggregate hash pass full reader validation.
    const verified = readProfileStateAutomationRunsDocument(
      inner.openDatabase!,
      readProfileStateRevision(inner.openDatabase!),
      'validated'
    )
    expect(verified).not.toBeNull()
    expect(verified).not.toBeUndefined()

    return { cold, postIdle }
  } finally {
    await store.freezeWritesAsync()
    await authority.close()
  }
}

describe('automation run commit serialization performance contract', () => {
  // Each scale imports, cold-reads and re-hashes its whole history several times; x64 macOS CI runs that ~10x slower than Apple Silicon.
  it.each([
    // 10k runs x 8 KiB output (~86 MB history).
    { scale: 'N=10k', count: 10_000, outputBytes: 8_192, maxBytes: 16_384 },
    // 100k runs x 256 B output (~72 MB history).
    { scale: '10N=100k', count: 100_000, outputBytes: 256, maxBytes: 4_096 }
  ])(
    'bounds main-thread JSON serialization to the single changed run at $scale (cold and post-idle)',
    async ({ scale, count, outputBytes, maxBytes }) => {
      const { cold, postIdle } = await measureCommitsAtScale(count, outputBytes)

      const cases: readonly [string, typeof cold, number][] = [
        [`${scale} cold`, cold, 100],
        [`${scale} post-idle`, postIdle, 10]
      ]
      for (const [label, result, maxTotalChanges] of cases) {
        expect(result.wholeAutomationDomains, label).toBe(0)
        expect(result.stringifiedRunCalls, label).toBe(1)
        expect(result.stringifiedRunBytes, label).toBeLessThanOrEqual(maxBytes)
        expect(result.patchUpdateIds, label).toHaveLength(1)
        expect(result.updatedRunRows, label).toBe(1)
        expect(result.sqliteRowChanges, label).toBeLessThanOrEqual(maxTotalChanges)
      }
    },
    120_000
  )

  it('keeps the complete-document fallback working for legacy duplicate-ID histories', async () => {
    const dir = makeTempDir('orca-auto-runs-legacy-dup-perf-')
    installFakeAppEnvironment({ getPath: () => dir })
    const dbPath = join(dir, 'profile-state.db')
    const dataFile = join(dir, 'orca-data.json')
    const profileId = 'legacy-dup-scale'

    const baseFixture = buildProfileStateCutoverFixture(dir)
    const automation = baseFixture.automations[0]!
    const runs = buildRuns(50, automation.id, 256)
    runs[1]!.id = runs[0]!.id // legacy duplicate run id

    const seeder = new ProfileStateSqliteAuthority(dbPath, profileId)
    seeder.writeSerializedState(
      Buffer.from(JSON.stringify({ ...baseFixture, automationRuns: runs }))
    )
    seeder.close()

    const inner = new ProfileStateSqliteAuthority(dbPath, profileId)
    const initialState = inner.readInitialState()
    const parsed = initialState.takeParsedState?.()
    const authority = new DelayedAuthority(inner)
    const store = new Store({
      dataFile,
      profileStateAuthority: authority,
      initialAuthorityState: {
        authority,
        takeParsedState: () => parsed
      }
    })
    const runWriter = createAutomationRunWriter(store, null)

    try {
      await runWriter.updateRun({
        runId: 'run-49',
        status: 'dispatch_failed',
        error: 'legacy-cancel'
      })
      expect(
        inner
          .openDatabase!.prepare(
            `SELECT presence FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`
          )
          .get('automationRuns')
      ).toEqual({ presence: 'document' })
      expect(store.listAutomationRuns().find((r) => r.id === 'run-49')?.error).toBe('legacy-cancel')
    } finally {
      await store.freezeWritesAsync()
      await authority.close()
    }
  })
})
