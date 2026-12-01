import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { ProfileStateWorkerAuthority } from '../profile-state-worker-authority'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { isRecord } from '../documents/profile-state-document-validation'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'

let bundleRoot: string
let workerPath: string
const roots: string[] = []
const clients: ProfileStateWriteWorkerClient[] = []
const workerAuthorities: ProfileStateWorkerAuthority[] = []

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-run-delta-bundle-'))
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
  await Promise.all([
    ...clients.splice(0).map((client) => client.close().catch(() => {})),
    ...workerAuthorities.splice(0).map((authority) => authority.close().catch(() => {}))
  ])
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

const PROFILE = 'run-delta-test'

function database(): { path: string; authority: ProfileStateSqliteAuthority } {
  const root = mkdtempSync(join(tmpdir(), 'orca-run-delta-'))
  roots.push(root)
  const path = join(root, 'profile-state.db')
  openProfileStateDatabase(path, PROFILE).db.close()
  const authority = new ProfileStateSqliteAuthority(path, PROFILE)
  authority.readInitialState().takeParsedState?.()
  authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
  return { path, authority }
}

function startWriter(path: string, revision: number): ProfileStateWriteWorkerClient {
  const client = new ProfileStateWriteWorkerClient(
    { databasePath: path, profileId: PROFILE, revision },
    { workerPath }
  )
  clients.push(client)
  return client
}

function storedRuns(path: string): unknown {
  const opened = openProfileStateDatabaseReadOnly(path, PROFILE)
  try {
    return {
      rows: opened.db
        .prepare(
          'SELECT run_id, ordinal, payload, content_hash FROM profile_state_automation_runs ORDER BY ordinal'
        )
        .all(),
      meta: opened.db
        .prepare(
          'SELECT presence, domain_version, content_hash FROM profile_state_automation_runs_meta'
        )
        .all(),
      document: opened.db
        .prepare(
          "SELECT payload, content_hash FROM profile_state_documents WHERE domain = 'automationRuns'"
        )
        .all()
    }
  } finally {
    opened.db.close()
  }
}

type Run = { id: string; status: string; error?: string }
const run = (id: string, status: string): Run => ({ id, status })
const replaced = (runs: Run[], id: string, change: Partial<Run>): Run[] =>
  runs.map((entry) => (entry.id === id ? { ...entry, ...change } : entry))

it('stores the same run rows and history hash whether the writer gets every run or only the changed ones', async () => {
  const reference = database()
  const delta = database()
  let writer = startWriter(delta.path, delta.authority.retireForWorker().revision)
  await writer.ready

  let runs = [run('r1', 'completed'), run('r2', 'dispatched'), run('r3', 'pending')]
  // `serialized`: runs main turns into JSON; a restarted writer holds none, so it gets them all.
  const histories: ({ label: string; runs: Run[]; serialized: number } | 'restart')[] = [
    { label: 'create', runs, serialized: 3 },
    {
      label: 'update',
      runs: (runs = replaced(runs, 'r3', { status: 'dispatched' })),
      serialized: 1
    },
    {
      label: 'cancel',
      runs: (runs = replaced(runs, 'r2', { status: 'dispatch_failed', error: 'Cancelled' })),
      serialized: 1
    },
    { label: 'create another', runs: (runs = [...runs, run('r4', 'pending')]), serialized: 1 },
    { label: 'prune', runs: (runs = runs.slice(1)), serialized: 0 },
    'restart',
    {
      label: 'update after restart',
      runs: (runs = replaced(runs, 'r4', { status: 'completed' })),
      serialized: 3
    },
    { label: 'repeated id', runs: (runs = [...runs, runs[0]]), serialized: 0 },
    { label: 'back to rows', runs: (runs = runs.slice(0, -1)), serialized: 0 }
  ]
  for (const history of histories) {
    if (history === 'restart') {
      const revision = writer.lastAcknowledgedRevision
      await writer.close()
      writer = startWriter(delta.path, revision)
      await writer.ready
      continue
    }
    reference.authority.writeSerializedAutomationRuns([], history.runs)
    const stringify = vi.spyOn(JSON, 'stringify')
    const written = writer.writeSerializedAutomationRuns([], history.runs)
    const serialized = stringify.mock.calls.filter(([value]) =>
      history.runs.some((entry) => entry === value)
    ).length
    stringify.mockRestore()
    await written
    expect(serialized, history.label).toBe(history.serialized)
    expect(storedRuns(delta.path), history.label).toEqual(storedRuns(reference.path))
  }
  reference.authority.close()
})

function automationRun(id: string, status: AutomationRun['status']): AutomationRun {
  return {
    id,
    automationId: 'automation-1',
    title: 'Daily check',
    status,
    trigger: 'scheduled',
    scheduledFor: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    dispatchedAt: status === 'dispatched' ? 1_700_000_000_500 : null,
    createdAt: 1_700_000_000_000,
    workspaceId: null,
    workspaceDisplayName: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    runContext: null,
    sourceContext: null,
    error: null
  }
}

function isAutomationRun(value: unknown): value is AutomationRun {
  return isRecord(value) && typeof value.id === 'string' && typeof value.status === 'string'
}

it('rehydrates on cold start and after idle worker stop even when unrelated domains write in between', async () => {
  const reference = database()
  const delta = database()
  const initialRuns: AutomationRun[] = [
    automationRun('r1', 'completed'),
    automationRun('r2', 'dispatched'),
    automationRun('r3', 'pending')
  ]
  reference.authority.writeSerializedAutomationRuns([], initialRuns)
  delta.authority.writeSerializedAutomationRuns([], initialRuns)
  reference.authority.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
  delta.authority.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
  delta.authority.close()

  // Cold start: reload from SQLite and seed ProfileStateWorkerAuthority from readInitialState().
  const bootstrap = new ProfileStateSqliteAuthority(delta.path, PROFILE)
  const initial = bootstrap.readInitialState()
  const parsed = initial.takeParsedState?.()
  expect(initial.automationRunsBase).toBeDefined()
  const rawLoaded = parsed?.automationRuns
  if (!Array.isArray(rawLoaded) || !rawLoaded.every(isAutomationRun)) {
    throw new Error('Expected loaded AutomationRun array')
  }
  const loadedRuns: AutomationRun[] = rawLoaded
  const workerAuthority = new ProfileStateWorkerAuthority(bootstrap.retireForWorker(), {
    workerPath,
    writerIdleStopMs: 40
  })
  workerAuthorities.push(workerAuthority)
  workerAuthority.seedAutomationRunSnapshot(initial.automationRunsBase!, loadedRuns)
  await workerAuthority.ready

  // 1. Cold cancel after profile load: main serializes only 1 run.
  const cancelled: AutomationRun[] = loadedRuns.map((entry) =>
    entry.id === 'r2' ? { ...entry, status: 'dispatch_failed', error: 'Cancelled' } : entry
  )
  reference.authority.writeSerializedAutomationRuns([], cancelled)
  const coldSpy = vi.spyOn(JSON, 'stringify')
  const coldWrite = workerAuthority.writeSerializedAutomationRuns([], cancelled)
  const coldSerialized = coldSpy.mock.calls.filter(([value]) =>
    cancelled.some((entry) => entry === value)
  ).length
  coldSpy.mockRestore()
  await coldWrite
  expect(coldSerialized).toBe(1)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))

  // 2. Wait for idle worker stop, write an unrelated domain (reopens fresh worker), then update 1 run.
  const infoSpy = vi.spyOn(console, 'info')
  // ast-grep-ignore: test-no-real-time-wait -- real worker thread idle-stop timer cannot use fake timers across worker_threads
  await new Promise((resolve) => setTimeout(resolve, 120))
  await workerAuthority.writeSerializedDomains([
    { domain: 'settings', payload: '{"theme":"system"}' }
  ])
  expect(
    infoSpy.mock.calls.some(([message]) =>
      String(message).includes('Reopened the idle profile writer')
    )
  ).toBe(true)
  infoSpy.mockRestore()
  reference.authority.writeSerializedDomains([
    { domain: 'settings', payload: '{"theme":"system"}' }
  ])

  const updated: AutomationRun[] = cancelled.map((entry) =>
    entry.id === 'r3' ? { ...entry, status: 'completed' } : entry
  )
  reference.authority.writeSerializedAutomationRuns([], updated)
  const postIdleSpy = vi.spyOn(JSON, 'stringify')
  const postIdleWrite = workerAuthority.writeSerializedAutomationRuns([], updated)
  const postIdleSerialized = postIdleSpy.mock.calls.filter(([value]) =>
    updated.some((entry) => entry === value)
  ).length
  postIdleSpy.mockRestore()
  await postIdleWrite
  expect(postIdleSerialized).toBe(1)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))
  reference.authority.close()
})

it('falls back to writeAll on mismatched persistedBase or legacy document mode, and recovers after failed writes', async () => {
  const reference = database()
  const delta = database()
  const initialRuns = [run('r1', 'completed'), run('r2', 'dispatched'), run('r3', 'pending')]
  reference.authority.writeSerializedAutomationRuns([], initialRuns)
  delta.authority.writeSerializedAutomationRuns([], initialRuns)
  const writer = startWriter(delta.path, delta.authority.retireForWorker().revision)
  await writer.ready

  // Seed with a stale/mismatched persistedBase -> worker rejects delta with snapshot miss -> client falls back to writeAll().
  writer.seedAutomationRunSnapshot(
    { revision: 999, contentHash: '0'.repeat(64), count: initialRuns.length },
    initialRuns
  )
  const cancelled = replaced(initialRuns, 'r2', { status: 'dispatch_failed', error: 'Cancelled' })
  reference.authority.writeSerializedAutomationRuns([], cancelled)
  const fallbackSpy = vi.spyOn(JSON, 'stringify')
  const fallbackWrite = writer.writeSerializedAutomationRuns([], cancelled)
  await fallbackWrite
  const fallbackSerialized = fallbackSpy.mock.calls.filter(([value]) =>
    cancelled.some((entry) => entry === value)
  ).length
  fallbackSpy.mockRestore()
  // Initial delta serialized 1 run, then snapshot-miss fallback serialized all 3 runs.
  expect(fallbackSerialized).toBe(1 + cancelled.length)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))

  // Failed write (invalid replacement JSON) clears runSnapshot; retry commits cleanly and restores delta mode.
  const retried = replaced(cancelled, 'r3', { status: 'completed' })
  await expect(
    writer.writeSerializedAutomationRuns([{ domain: 'settings', payload: '{bad json' }], retried)
  ).rejects.toThrow()
  reference.authority.writeSerializedAutomationRuns([], retried)
  await writer.writeSerializedAutomationRuns([], retried)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))

  // Subsequent write after recovery is back to O(1) delta.
  const afterRecovery = replaced(retried, 'r1', { status: 'dispatch_failed', error: 'Cancelled' })
  reference.authority.writeSerializedAutomationRuns([], afterRecovery)
  const recoverySpy = vi.spyOn(JSON, 'stringify')
  const recoveryWrite = writer.writeSerializedAutomationRuns([], afterRecovery)
  const recoverySerialized = recoverySpy.mock.calls.filter(([value]) =>
    afterRecovery.some((entry) => entry === value)
  ).length
  recoverySpy.mockRestore()
  await recoveryWrite
  expect(recoverySerialized).toBe(1)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))

  // Legacy whole-doc mode (duplicate run IDs) does not emit a persistedBase on load and falls back cleanly.
  const duplicateRuns = [...afterRecovery, afterRecovery[0]]
  reference.authority.writeSerializedAutomationRuns([], duplicateRuns)
  await writer.writeSerializedAutomationRuns([], duplicateRuns)
  await writer.close()
  const legacyCheck = new ProfileStateSqliteAuthority(delta.path, PROFILE)
  const legacyInitial = legacyCheck.readInitialState()
  legacyInitial.takeParsedState?.()
  expect(legacyInitial.automationRunsBase).toBeUndefined()
  const legacyWriter = startWriter(delta.path, legacyCheck.retireForWorker().revision)
  await legacyWriter.ready
  // Even with a stale persistedBase, legacy document storage rejects rehydration and falls back to writeAll().
  legacyWriter.seedAutomationRunSnapshot(
    { revision: 1, contentHash: 'a'.repeat(64), count: duplicateRuns.length },
    duplicateRuns
  )
  const backToUnique = duplicateRuns.slice(0, -1)
  reference.authority.writeSerializedAutomationRuns([], backToUnique)
  await legacyWriter.writeSerializedAutomationRuns([], backToUnique)
  expect(storedRuns(delta.path)).toEqual(storedRuns(reference.path))
  reference.authority.close()
})
