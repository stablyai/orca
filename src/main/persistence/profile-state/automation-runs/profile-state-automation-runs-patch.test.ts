import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { createAutomationRunWriter } from '../../../automations/run-history/run-writer'
import { buildProfileStateCutoverFixture } from '../../profile-state-cutover-fixture'
import { fixture as delayedFixture } from '../../loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { Store } from '../../loading-store/store'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { readProfileStateRevision } from '../database/profile-state-revision'
import {
  hashProfileStatePayload,
  isRecord,
  ProfileStateDocumentCorruptionError
} from '../documents/profile-state-document-validation'
import {
  exportProfileStateJson,
  importProfileStateJson
} from '../documents/profile-state-documents'
import { writeProfileStateDomains } from '../documents/profile-state-domain-writes'
import {
  forgetCommittedProfileStateDomains,
  profileStateWriterPatching
} from '../documents/profile-state-patched-domains'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { ProfileStateWorkerAuthority } from '../profile-state-worker-authority'
import {
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from './profile-state-automation-runs-model'
import { forgetCommittedAutomationRunsCheckpoints } from './profile-state-automation-runs-patch'
import { serializeAutomationRunsPatch } from './profile-state-automation-runs-patch-codec'
import { readProfileStateAutomationRunsDocument } from './profile-state-automation-runs-reader'

let bundleRoot = ''
let workerPath = ''
const tempDirs: string[] = []
const authoritiesToClose: { close: () => Promise<void> | void }[] = []

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-auto-patch-worker-'))
  workerPath = join(bundleRoot, 'profile-state-writer-worker-entry.js')
  await build({
    entryPoints: [
      resolve('src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts')
    ],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  forgetCommittedProfileStateDomains()
  for (const authority of authoritiesToClose.splice(0)) {
    await Promise.resolve(authority.close()).catch(() => {})
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

afterAll(() => {
  if (bundleRoot) {
    rmSync(bundleRoot, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeRun(
  id: string,
  runNumber: number,
  overrides: Partial<AutomationRun> = {}
): AutomationRun {
  return {
    id,
    automationId: 'automation-1',
    runNumber,
    runContext: null,
    sourceContext: null,
    title: `Run ${runNumber}`,
    scheduledFor: 1_700_000_000_000 + runNumber * 1000,
    status: 'completed',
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
      content: `output-${id}`,
      capturedAt: 1_700_000_000_000 + runNumber * 1000,
      truncated: false
    },
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_700_000_000_000 + runNumber * 1000,
    dispatchedAt: 1_700_000_000_000 + runNumber * 1000,
    createdAt: 1_700_000_000_000 + runNumber * 1000,
    ...overrides
  }
}

function isRunRecord(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value) && typeof value.id === 'string' && 'automationId' in value
}

function readRunRecords(value: unknown): (Record<string, unknown> & { id: string })[] {
  if (!Array.isArray(value)) {
    throw new Error('Expected parsed automationRuns array')
  }
  return value.map((entry) => {
    if (!isRunRecord(entry)) {
      throw new Error('Expected parsed automation run record')
    }
    return entry
  })
}

function dumpAutomationRunTables(db: ReturnType<typeof openProfileStateDatabase>['db']) {
  return {
    meta: db.prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`).all(),
    rows: db
      .prepare(
        `SELECT run_id, ordinal, payload, content_hash, revision, updated_at
         FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} ORDER BY ordinal`
      )
      .all(),
    exported: exportProfileStateJson(db)
  }
}

describe('automation runs keyed row patches', () => {
  it('produces bit-for-bit identical SQLite rows, metadata, and JSON exports as full-array writes', () => {
    const dir = makeTempDir('orca-auto-patch-parity-')
    const { db: dbPatch } = openProfileStateDatabase(join(dir, 'patch.db'), 'parity')
    const { db: dbFull } = openProfileStateDatabase(join(dir, 'full.db'), 'parity')
    try {
      let clock = 1_700_000_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => clock)

      const initial = [
        makeRun('r0', 1),
        makeRun('r1', 2),
        makeRun('r2', 3),
        makeRun('r3', 4),
        makeRun('r4', 5)
      ]
      importProfileStateJson(dbPatch, JSON.stringify({ automationRuns: initial }), {
        now: () => clock
      })
      importProfileStateJson(dbFull, JSON.stringify({ automationRuns: initial }), {
        now: () => clock
      })

      let revision = 1
      let fullState = [...initial]

      const step = (
        patchInput: { deletes: string[]; updates: AutomationRun[]; appends: AutomationRun[] },
        nextFullState: AutomationRun[],
        forgetWarm = false
      ) => {
        clock += 5_000
        if (forgetWarm) {
          forgetCommittedAutomationRunsCheckpoints(dbPatch)
        }
        const patchResult = writeProfileStateDomains(dbPatch, {
          expectedRevision: revision,
          replacements: [],
          automationRunsPatch: serializeAutomationRunsPatch(patchInput),
          patching: profileStateWriterPatching
        })
        const fullResult = writeProfileStateDomains(dbFull, {
          expectedRevision: revision,
          replacements: [],
          automationRunsAfter: nextFullState
        })
        expect(patchResult).toEqual(fullResult)
        revision = patchResult.revision
        fullState = nextFullState
        expect(dumpAutomationRunTables(dbPatch)).toEqual(dumpAutomationRunTables(dbFull))
      }

      // 1. Cold in-place update of middle row (untouched rows keep their original revision/updated_at).
      const r2Updated = makeRun('r2', 3, { status: 'dispatch_failed', error: 'cancelled' })
      step(
        { deletes: [], updates: [r2Updated], appends: [] },
        fullState.map((r) => (r.id === 'r2' ? r2Updated : r)),
        true
      )

      // 2. Warm append of a new row.
      const r5 = makeRun('r5', 6, { status: 'pending' })
      step({ deletes: [], updates: [], appends: [r5] }, [...fullState, r5])

      // 3. Eviction + append (middle delete shifts subsequent ordinals).
      const r6 = makeRun('r6', 7, { status: 'pending' })
      step({ deletes: ['r1'], updates: [], appends: [r6] }, [
        ...fullState.filter((r) => r.id !== 'r1'),
        r6
      ])

      // 4. Post-idle same-ID delete + append (moves r0 to the tail with new payload).
      const r0Recreated = makeRun('r0', 8, { status: 'dispatched' })
      step(
        { deletes: ['r0'], updates: [], appends: [r0Recreated] },
        [...fullState.filter((r) => r.id !== 'r0'), r0Recreated],
        true
      )

      // 5. No-op update (identical payload must not bump revision or touch rows).
      step({ deletes: [], updates: [r2Updated], appends: [] }, fullState)

      // 5b. Identical delete + reappend of the tail row alone must be a no-op (preserve revision/updated_at).
      step({ deletes: [r0Recreated.id], updates: [], appends: [r0Recreated] }, fullState)

      // 5c. Identical delete + reappend alongside another changed row must preserve the tail row's metadata.
      const r2UpdatedAgain = makeRun('r2', 3, { status: 'completed', error: null })
      step(
        { deletes: [r0Recreated.id], updates: [r2UpdatedAgain], appends: [r0Recreated] },
        fullState.map((r) => (r.id === 'r2' ? r2UpdatedAgain : r))
      )

      // 6. Delete every remaining row -> empty array.
      step({ deletes: fullState.map((r) => r.id), updates: [], appends: [] }, [])
    } finally {
      dbPatch.close()
      dbFull.close()
    }
  })

  it('rejects corrupted stored history against the base aggregate hash on both cold and warm paths', () => {
    const dir = makeTempDir('orca-auto-patch-corrupt-')
    const { db } = openProfileStateDatabase(join(dir, 'corrupt.db'), 'corrupt')
    try {
      // Seed 140 runs so checkpoints exist (stride 64 -> checkpoints at 63, 127, 139).
      const runs = Array.from({ length: 140 }, (_, i) => makeRun(`r-${i}`, i + 1))
      importProfileStateJson(db, JSON.stringify({ automationRuns: runs }))

      // Cold corruption check: tamper with r-0 payload and row content_hash, leaving meta unchanged.
      const tampered0 = JSON.stringify(makeRun('r-0', 1, { error: 'tampered-cold' }))
      db.prepare(
        `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} SET payload = ?, content_hash = ? WHERE run_id = ?`
      ).run(tampered0, hashProfileStatePayload(tampered0), 'r-0')

      const metaBeforeCold = db
        .prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`)
        .get()
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: 1,
          replacements: [],
          automationRunsPatch: serializeAutomationRunsPatch({
            deletes: [],
            updates: [makeRun('r-139', 140, { error: 'legit-edit' })],
            appends: []
          }),
          patching: profileStateWriterPatching
        })
      ).toThrowError(ProfileStateDocumentCorruptionError)
      expect(db.prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`).get()).toEqual(
        metaBeforeCold
      )

      // Restore r-0 and warm the worker checkpoints with one valid patch commit.
      const original0 = JSON.stringify(runs[0])
      db.prepare(
        `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} SET payload = ?, content_hash = ? WHERE run_id = ?`
      ).run(original0, hashProfileStatePayload(original0), 'r-0')
      const warmCommit = writeProfileStateDomains(db, {
        expectedRevision: 1,
        replacements: [],
        automationRunsPatch: serializeAutomationRunsPatch({
          deletes: [],
          updates: [makeRun('r-139', 140, { error: 'warm-ok' })],
          appends: []
        }),
        patching: profileStateWriterPatching
      })
      expect(warmCommit.revision).toBe(2)

      // Warm corruption check: tamper with r-130 (between checkpoint 127 and updated row 135).
      const tampered130 = JSON.stringify(makeRun('r-130', 131, { error: 'tampered-warm' }))
      db.prepare(
        `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} SET payload = ?, content_hash = ? WHERE run_id = ?`
      ).run(tampered130, hashProfileStatePayload(tampered130), 'r-130')

      const metaBeforeWarm = db
        .prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`)
        .get()
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: 2,
          replacements: [],
          automationRunsPatch: serializeAutomationRunsPatch({
            deletes: [],
            updates: [makeRun('r-135', 136, { error: 'legit-edit-2' })],
            appends: []
          }),
          patching: profileStateWriterPatching
        })
      ).toThrowError(ProfileStateDocumentCorruptionError)
      expect(db.prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`).get()).toEqual(
        metaBeforeWarm
      )

      // O(log n) MIN/MAX warm bounds query must search the ordinal index, never scan the table/index.
      const planRows = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT
            (SELECT MIN(ordinal) FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}) AS minOrdinal,
            (SELECT MAX(ordinal) FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}) AS maxOrdinal`
        )
        .all()
      const planDetails = planRows
        .map((entry) => (isRecord(entry) && typeof entry.detail === 'string' ? entry.detail : ''))
        .join('\n')
      expect(planDetails).toContain(
        `SEARCH ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} USING COVERING INDEX idx_profile_state_automation_runs_ordinal`
      )
      expect(planDetails).not.toContain(`SCAN ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}`)

      // Restore r-130, re-warm checkpoints, then fault-inject deletion of prefix row ordinal 0.
      const original130 = JSON.stringify(runs[130])
      db.prepare(
        `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} SET payload = ?, content_hash = ? WHERE run_id = ?`
      ).run(original130, hashProfileStatePayload(original130), 'r-130')
      const rewarm = writeProfileStateDomains(db, {
        expectedRevision: 2,
        replacements: [],
        automationRunsPatch: serializeAutomationRunsPatch({
          deletes: [],
          updates: [makeRun('r-139', 140, { error: 'warm-ok-2' })],
          appends: []
        }),
        patching: profileStateWriterPatching
      })
      expect(rewarm.revision).toBe(3)

      const row0Before = db
        .prepare(
          `SELECT run_id, ordinal, payload, content_hash, revision, updated_at
           FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE ordinal = 0`
        )
        .get()
      db.prepare(`DELETE FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE ordinal = 0`).run()
      const metaBeforePrefixDelete = db
        .prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`)
        .get()
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: 3,
          replacements: [],
          automationRunsPatch: serializeAutomationRunsPatch({
            deletes: [],
            updates: [makeRun('r-135', 136, { error: 'should-fail-prefix-delete' })],
            appends: []
          }),
          patching: profileStateWriterPatching
        })
      ).toThrowError(ProfileStateDocumentCorruptionError)
      expect(db.prepare(`SELECT * FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}`).get()).toEqual(
        metaBeforePrefixDelete
      )

      // Restore row 0, re-warm, then fault-inject deletion of tail row ordinal 139.
      if (!isRecord(row0Before)) {
        throw new Error('Expected row 0 snapshot')
      }
      db.prepare(
        `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
         (run_id, ordinal, payload, content_hash, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        row0Before.run_id,
        row0Before.ordinal,
        row0Before.payload,
        row0Before.content_hash,
        row0Before.revision,
        row0Before.updated_at
      )
      const rewarm2 = writeProfileStateDomains(db, {
        expectedRevision: 3,
        replacements: [],
        automationRunsPatch: serializeAutomationRunsPatch({
          deletes: [],
          updates: [makeRun('r-138', 139, { error: 'warm-ok-3' })],
          appends: []
        }),
        patching: profileStateWriterPatching
      })
      expect(rewarm2.revision).toBe(4)

      db.prepare(`DELETE FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE ordinal = 139`).run()
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: 4,
          replacements: [],
          automationRunsPatch: serializeAutomationRunsPatch({
            deletes: [],
            updates: [makeRun('r-135', 136, { error: 'should-fail-tail-delete' })],
            appends: []
          }),
          patching: profileStateWriterPatching
        })
      ).toThrowError(ProfileStateDocumentCorruptionError)
    } finally {
      db.close()
    }
  })

  it('persists cold restarts, run-writer updates, and transient retries via keyed patches', async () => {
    const appDir = makeTempDir('orca-auto-patch-durability-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const dbPath = join(appDir, 'profile-state.db')
    const dataFile = join(appDir, 'orca-data.json')
    const profileId = 'durability-test'

    const initial = buildProfileStateCutoverFixture(appDir)
    const automation = initial.automations[0]!
    const seededRuns = [
      makeRun('run-a', 1, { automationId: automation.id }),
      makeRun('run-b', 2, { automationId: automation.id, status: 'dispatched' })
    ]
    const bootstrap = new ProfileStateSqliteAuthority(dbPath, profileId)
    bootstrap.writeSerializedState(
      Buffer.from(JSON.stringify({ ...initial, automationRuns: seededRuns }))
    )
    const initialState = bootstrap.readInitialState()
    const parsedInitial = initialState.takeParsedState?.()
    const initHandoff = bootstrap.retireForWorker()
    const rawRunA = readRunRecords(parsedInitial?.automationRuns).find((r) => r.id === 'run-a')
    const rawOutputSnapshot = isRecord(rawRunA?.outputSnapshot) ? rawRunA.outputSnapshot : undefined
    expect(rawOutputSnapshot).toBeDefined()

    const workerAuthority = new ProfileStateWorkerAuthority(initHandoff, { workerPath })
    authoritiesToClose.push(workerAuthority)
    await workerAuthority.ready

    const store = new Store({
      dataFile,
      profileStateAuthority: workerAuthority,
      initialAuthorityState: {
        authority: workerAuthority,
        takeParsedState: () => parsedInitial
      }
    })
    const runWriter = createAutomationRunWriter(store, null)

    // Cold commit via runWriter (exercises flush + flushPendingOrThrowAsync coalescing).
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    await runWriter.updateRun({
      runId: 'run-b',
      status: 'dispatch_failed',
      error: 'cancelled-by-user'
    })
    const stringifiedValues: unknown[] = stringifySpy.mock.calls.map(([value]) => value)
    expect(stringifiedValues.some((v) => Array.isArray(v) && v.some(isRunRecord))).toBe(false)
    expect(stringifiedValues.some((v) => isRunRecord(v) && v.id === 'run-a')).toBe(false)
    stringifySpy.mockRestore()

    // listAutomationRuns() returns a deep-readonly view so untracked nested mutations fail typecheck.
    const readonlyRunA = store.listAutomationRuns().find((r) => r.id === 'run-a')
    expect(readonlyRunA?.outputSnapshot).not.toBeNull()
    const verifyReadonlyCompileGuard = (): void => {
      // @ts-expect-error ReadonlyAutomationRun forbids mutating nested outputSnapshot fields.
      readonlyRunA!.outputSnapshot!.content = 'compile-time-blocked'
      // @ts-expect-error ReadonlyAutomationRun forbids mutating top-level run fields.
      readonlyRunA!.status = 'completed'
    }
    expect(verifyReadonlyCompileGuard).toBeTypeOf('function')

    // Full checkpoint still persists an in-place edit below array identity.
    rawOutputSnapshot!.content = 'in-place-edited-before-checkpoint'
    await store.flushPendingOrThrowAsync({ fullCheckpoint: true })

    await store.freezeWritesAsync()
    await workerAuthority.close()

    // Reopen fresh reader and verify durability + exact normalized storage.
    const reopened = openProfileStateDatabase(dbPath, profileId)
    try {
      const doc = readProfileStateAutomationRunsDocument(
        reopened.db,
        readProfileStateRevision(reopened.db),
        'parsed'
      )
      expect(doc).not.toBeNull()
      expect(doc).not.toBeUndefined()
      expect(
        readRunRecords(doc?.value).map((r) => [
          r.id,
          r.status,
          r.error,
          isRecord(r.outputSnapshot) ? r.outputSnapshot.content : null
        ])
      ).toEqual([
        ['run-a', 'completed', null, 'in-place-edited-before-checkpoint'],
        ['run-b', 'dispatch_failed', 'cancelled-by-user', 'output-run-b']
      ])
    } finally {
      reopened.db.close()
    }
  })

  it('preserves queued run patches across a transient write failure and concurrent mutations', async () => {
    const appDir = makeTempDir('orca-auto-patch-retry-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await delayedFixture()
    const [automation] = store.listAutomations()
    expect(automation).toBeDefined()

    const r1 = store.createAutomationRun(automation!, 1_700_000_040_000, 'scheduled')
    const r2 = store.createAutomationRun(automation!, 1_700_000_002_000, 'scheduled')
    await store.flushPendingOrThrowAsync()

    authority.captures.length = 0
    authority.automationRunPatchCaptures.length = 0

    // Pause a failing write for r1, then mutate r2 while the failed write is in flight.
    const gate = authority.pause()
    authority.failNextWrite()
    store.updateAutomationRun({ runId: r1.id, status: 'dispatch_failed', error: 'first-failure' })
    const firstFlush = store.flushPendingOrThrowAsync()
    await gate.started.promise
    store.updateAutomationRun({ runId: r2.id, status: 'completed', error: null })
    // Clear the failed attempt's capture right before resolving so we observe only the retry.
    authority.captures.length = 0
    authority.automationRunPatchCaptures.length = 0
    gate.finish.resolve()
    await expect(firstFlush).rejects.toThrow('profile_state_write_failed')

    // Drain the queued retry: it must persist BOTH r1 and r2 as keyed patches (no whole replacement).
    await store.flushPendingOrThrowAsync()

    expect(authority.captures.flat().map((c) => c.domain)).not.toContain('automationRuns')
    const patchedIds = authority.automationRunPatchCaptures
      .flatMap((p) => p.updates.map((u) => u.id))
      .sort()
    expect(patchedIds).toEqual([r1.id, r2.id].sort())

    const saved = readRunRecords(readState().automationRuns)
    expect(saved.find((r) => r.id === r1.id)?.error).toBe('first-failure')
    expect(saved.find((r) => r.id === r2.id)?.status).toBe('completed')
  })

  it('falls back to complete-document storage for legacy duplicate-ID histories and normalizes once unique', async () => {
    const appDir = makeTempDir('orca-auto-patch-legacy-dup-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const dbPath = join(appDir, 'profile-state.db')
    const dataFile = join(appDir, 'orca-data.json')
    const profileId = 'legacy-dup-test'

    const initial = buildProfileStateCutoverFixture(appDir)
    const automation1 = initial.automations[0]!
    const automation2 = { ...automation1, id: 'automation-2', name: 'Automation 2' }
    const duplicateHistory = [
      makeRun('dup-id', 1, { automationId: automation2.id, status: 'completed' }),
      makeRun('dup-id', 2, { automationId: automation2.id, status: 'completed' }),
      makeRun('unique-id', 1, { automationId: automation1.id, status: 'dispatched' })
    ]

    const bootstrap = new ProfileStateSqliteAuthority(dbPath, profileId)
    bootstrap.writeSerializedState(
      Buffer.from(
        JSON.stringify({
          ...initial,
          automations: [automation1, automation2],
          automationRuns: duplicateHistory
        })
      )
    )
    const initialState = bootstrap.readInitialState()
    const parsedInitial = initialState.takeParsedState?.()
    const initHandoff = bootstrap.retireForWorker()

    // Confirm SQLite stored the duplicate-ID history in legacy document storage.
    const verifyBefore = openProfileStateDatabase(dbPath, profileId)
    expect(
      verifyBefore.db
        .prepare(
          `SELECT presence FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`
        )
        .get('automationRuns')
    ).toEqual({ presence: 'document' })
    verifyBefore.db.close()

    const workerAuthority = new ProfileStateWorkerAuthority(initHandoff, { workerPath })
    authoritiesToClose.push(workerAuthority)
    await workerAuthority.ready

    const store = new Store({
      dataFile,
      profileStateAuthority: workerAuthority,
      initialAuthorityState: {
        authority: workerAuthority,
        takeParsedState: () => parsedInitial
      }
    })

    // Updating the unique run hits the worker's document fallback and retries seamlessly.
    store.updateAutomationRun({ runId: 'unique-id', status: 'dispatch_failed', error: 'cancelled' })
    await store.flushPendingOrThrowAsync()

    // Deleting automation-2 removes the duplicate IDs; the next write normalizes back to rows.
    store.deleteAutomation(automation2.id)
    await store.flushPendingOrThrowAsync()

    // Subsequent updates now commit directly to normalized rows.
    const usage = {
      status: 'known' as const,
      provider: 'codex' as const,
      model: 'gpt-5',
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 30,
      estimatedCostUsd: 0.001,
      estimatedCostSource: 'api_equivalent' as const,
      providerSessionId: 'sess-1',
      attribution: 'provider_session_time_window' as const,
      collectedAt: 1_700_000_009_000,
      unavailableReason: null,
      unavailableMessage: null
    }
    store.updateAutomationRun({
      runId: 'unique-id',
      status: 'dispatch_failed',
      error: 'cancelled',
      usage
    })
    await store.flushPendingOrThrowAsync()

    await store.freezeWritesAsync()
    await workerAuthority.close()

    const verifyAfter = openProfileStateDatabase(dbPath, profileId)
    try {
      expect(
        verifyAfter.db
          .prepare(
            `SELECT presence FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`
          )
          .get('automationRuns')
      ).toEqual({ presence: 'array' })
      const doc = readProfileStateAutomationRunsDocument(
        verifyAfter.db,
        readProfileStateRevision(verifyAfter.db),
        'parsed'
      )
      expect(readRunRecords(doc?.value).map((r) => [r.id, r.error, r.usage])).toEqual([
        ['unique-id', 'cancelled', usage]
      ])
    } finally {
      verifyAfter.db.close()
    }
  })

  it('falls back cleanly when deleting an automation whose legacy run has a non-string id', async () => {
    const appDir = makeTempDir('orca-auto-patch-nonstring-id-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const dbPath = join(appDir, 'profile-state.db')
    const dataFile = join(appDir, 'orca-data.json')
    const profileId = 'nonstring-id-test'

    const initial = buildProfileStateCutoverFixture(appDir)
    const automation1 = initial.automations[0]!
    const automation2 = { ...automation1, id: 'automation-malformed', name: 'Malformed' }
    const malformedRun = {
      ...makeRun('placeholder', 1, { automationId: automation2.id }),
      id: 42
    }
    const normalRun = makeRun('run-ok', 1, { automationId: automation1.id })

    const bootstrap = new ProfileStateSqliteAuthority(dbPath, profileId)
    bootstrap.writeSerializedState(
      Buffer.from(
        JSON.stringify({
          ...initial,
          automations: [automation1, automation2],
          automationRuns: [malformedRun, normalRun]
        })
      )
    )
    const parsedInitial = bootstrap.readInitialState().takeParsedState?.()
    const initHandoff = bootstrap.retireForWorker()

    const workerAuthority = new ProfileStateWorkerAuthority(initHandoff, { workerPath })
    authoritiesToClose.push(workerAuthority)
    await workerAuthority.ready

    const store = new Store({
      dataFile,
      profileStateAuthority: workerAuthority,
      initialAuthorityState: {
        authority: workerAuthority,
        takeParsedState: () => parsedInitial
      }
    })

    // Deleting automation2 removes the numeric-id run; tracker must fall back instead of failing protocol validation.
    store.deleteAutomation(automation2.id)
    await store.flushPendingOrThrowAsync()

    await store.freezeWritesAsync()
    await workerAuthority.close()

    const reopened = openProfileStateDatabase(dbPath, profileId)
    try {
      const doc = readProfileStateAutomationRunsDocument(
        reopened.db,
        readProfileStateRevision(reopened.db),
        'parsed'
      )
      expect(readRunRecords(doc?.value).map((r) => r.id)).toEqual(['run-ok'])
    } finally {
      reopened.db.close()
    }
  })

  it('routes every production store automation-run mutation through the change tracker', async () => {
    const appDir = makeTempDir('orca-auto-patch-all-mutations-')
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await delayedFixture()
    const [automation] = store.listAutomations()
    expect(automation).toBeDefined()
    store.updateAutomation(automation!.id, {
      rrule: '* * * * *',
      dtstart: 1_700_000_040_000,
      timezone: 'UTC',
      timezoneExplicit: true
    })
    const initialRunIds = store.listAutomationRuns(automation!.id).map((r) => r.id)

    const expectTrackedPatch = async (
      label: string,
      mutate: () => void,
      checkPatch: (patches: typeof authority.automationRunPatchCaptures) => void
    ) => {
      authority.captures.length = 0
      authority.automationRunPatchCaptures.length = 0
      mutate()
      await store.flushPendingOrThrowAsync()
      expect(
        authority.captures.flat().map((c) => c.domain),
        label
      ).not.toContain('automationRuns')
      checkPatch(authority.automationRunPatchCaptures)
    }

    // 1. createAutomationRun -> append
    let createdId = ''
    await expectTrackedPatch(
      'createAutomationRun',
      () => {
        const created = store.createAutomationRun(automation!, 1_700_000_040_000, 'scheduled')
        createdId = created.id
      },
      (patches) => expect(patches.flatMap((p) => p.appends.map((u) => u.id))).toEqual([createdId])
    )

    const beforeUpdate = store.getAutomationRunsSnapshot()
    expect(store.getAutomationRunsSnapshot()).toBe(beforeUpdate)

    // 2. updateAutomationRun -> update
    await expectTrackedPatch(
      'updateAutomationRun',
      () => {
        store.updateAutomationRun({
          runId: createdId,
          status: 'skipped_unavailable',
          error: 'host-offline',
          workspaceId: 'ws-alpha'
        })
      },
      (patches) => expect(patches.flatMap((p) => p.updates.map((u) => u.id))).toEqual([createdId])
    )

    const afterUpdate = store.getAutomationRunsSnapshot()
    expect(afterUpdate).toHaveLength(beforeUpdate.length)
    expect(afterUpdate).not.toBe(beforeUpdate)
    expect(afterUpdate.find((run) => run.id === createdId)?.status).toBe('skipped_unavailable')

    // 3. recordRepeatedAutomationSkip (occurrence folding) -> update
    await expectTrackedPatch(
      'recordRepeatedAutomationSkip',
      () => {
        const folded = store.recordRepeatedAutomationSkip(
          automation!.id,
          'host-offline',
          1_700_000_100_000
        )
        expect(folded?.id).toBe(createdId)
      },
      (patches) => expect(patches.flatMap((p) => p.updates.map((u) => u.id))).toEqual([createdId])
    )

    // 4. snapshotAutomationRunWorkspaceDisplayName -> update
    await expectTrackedPatch(
      'snapshotAutomationRunWorkspaceDisplayName',
      () => {
        const updatedCount = store.snapshotAutomationRunWorkspaceDisplayName(
          hostWorktreeTarget({ id: 'ws-alpha', hostId: 'local' }),
          'Renamed Workspace'
        )
        expect(updatedCount).toBe(1)
      },
      (patches) => expect(patches.flatMap((p) => p.updates.map((u) => u.id))).toEqual([createdId])
    )

    // 5. foldAutomationEvent -> update (on an event-triggered run)
    let eventRunId = ''
    await expectTrackedPatch(
      'createEventRun',
      () => {
        eventRunId = store.createAutomationRun(automation!, 1_700_000_070_000, 'event', {
          triggerId: 'trig-1',
          source: 'github',
          event: 'comment',
          key: 'ev-1',
          subject: 'issue#1',
          occurredAt: 1_700_000_070_000
        }).id
      },
      (patches) => expect(patches.flatMap((p) => p.appends.map((u) => u.id))).toEqual([eventRunId])
    )
    await expectTrackedPatch(
      'foldAutomationEvent',
      () => {
        const folded = store.foldAutomationEvent(automation!.id, {
          triggerId: 'trig-1',
          source: 'github',
          event: 'comment',
          key: 'ev-2',
          subject: 'issue#1',
          occurredAt: 1_700_000_080_000
        })
        expect(folded?.id).toBe(eventRunId)
      },
      (patches) => expect(patches.flatMap((p) => p.updates.map((u) => u.id))).toEqual([eventRunId])
    )

    // 6. deleteAutomation -> delete
    await expectTrackedPatch(
      'deleteAutomation',
      () => {
        store.deleteAutomation(automation!.id)
      },
      (patches) =>
        expect(patches.flatMap((p) => p.deletes).sort()).toEqual(
          [...initialRunIds, createdId, eventRunId].sort()
        )
    )

    expect(readRunRecords(readState().automationRuns)).toEqual([])
  })
})
