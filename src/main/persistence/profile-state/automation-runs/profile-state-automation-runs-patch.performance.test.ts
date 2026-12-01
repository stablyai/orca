// Perf contract: automation commits (finish, usage update, cancel) previously re-serialized the
// entire retained automationRuns history on Electron main whenever cold, after restart, or after
// 5 idle minutes (~86 MB / 42 ms at 10k runs x 8 KiB, ~72 MB / 119 ms at 100k runs). Commits must
// stringify and send only the changed run(s) keyed by run id, bounded and independent of N.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { createAutomationRunWriter } from '../../../automations/run-history/run-writer'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { DelayedAuthority } from '../../loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { Store } from '../../loading-store/store'
import { isRecord } from '../documents/profile-state-document-validation'
import { readProfileStateRevision } from '../database/profile-state-revision'
import { forgetCommittedProfileStateDomains } from '../documents/profile-state-patched-domains'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import {
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from './profile-state-automation-runs-model'
import { readProfileStateAutomationRunsDocument } from './profile-state-automation-runs-reader'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  forgetCommittedProfileStateDomains()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function readTotalChanges(db: NonNullable<ProfileStateSqliteAuthority['openDatabase']>): number {
  const row: unknown = db.prepare('SELECT total_changes() AS count').get()
  return isRecord(row) && typeof row.count === 'number' ? row.count : -1
}

function buildRuns(count: number, automationId: string, outputBytes: number): AutomationRun[] {
  const content = 'x'.repeat(outputBytes)
  return Array.from({ length: count }, (_, i) => {
    const ts = 1_700_000_000_000 + i
    return {
      id: `run-${i}`,
      automationId,
      runNumber: i + 1,
      runContext: null,
      sourceContext: null,
      title: `Run ${i + 1}`,
      scheduledFor: ts,
      status: i === count - 1 ? 'dispatched' : 'completed',
      trigger: 'scheduled',
      workspaceId: null,
      workspaceDisplayName: null,
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: {
        format: 'plain_text',
        content,
        capturedAt: ts,
        truncated: false
      },
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: ts,
      dispatchedAt: ts,
      createdAt: ts
    }
  })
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
    const origStringify = JSON.stringify
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((
      value: unknown,
      replacer?: Parameters<typeof JSON.stringify>[1],
      space?: Parameters<typeof JSON.stringify>[2]
    ) => {
      const out = origStringify(value, replacer as never, space)
      if (
        out !== undefined &&
        (value ===
          (store as unknown as { state: { automationRuns: unknown } }).state.automationRuns ||
          (isRecord(value) && typeof value.id === 'string' && value.id.startsWith('run-')))
      ) {
        stringifiedRunCalls += 1
        stringifiedRunBytes += Buffer.byteLength(out, 'utf8')
      }
      return out
    }) as typeof JSON.stringify)

    try {
      await runWriter.updateRun({ runId, status: 'dispatch_failed', error })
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
      isRecord(updatedRunRow) && typeof updatedRunRow.count === 'number' ? updatedRunRow.count : -1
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
  it('bounds main-thread JSON serialization to the single changed run at N=10k and 10N=100k (cold and post-idle)', async () => {
    // 10k runs x 8 KiB output (~86 MB history) and 100k runs x 256 B output (~72 MB history).
    const at10k = await measureCommitsAtScale(10_000, 8_192)
    const at100k = await measureCommitsAtScale(100_000, 256)

    for (const [label, result, maxBytes, maxTotalChanges] of [
      ['10k cold', at10k.cold, 16_384, 100],
      ['10k post-idle', at10k.postIdle, 16_384, 10],
      ['100k cold', at100k.cold, 4_096, 100],
      ['100k post-idle', at100k.postIdle, 4_096, 10]
    ] as const) {
      expect(result.wholeAutomationDomains, label).toBe(0)
      expect(result.stringifiedRunCalls, label).toBe(1)
      expect(result.stringifiedRunBytes, label).toBeLessThanOrEqual(maxBytes)
      expect(result.patchUpdateIds, label).toHaveLength(1)
      expect(result.updatedRunRows, label).toBe(1)
      expect(result.sqliteRowChanges, label).toBeLessThanOrEqual(maxTotalChanges)
    }
  }, 60_000)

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
