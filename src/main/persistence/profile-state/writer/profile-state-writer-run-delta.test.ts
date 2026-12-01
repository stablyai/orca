import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'

let bundleRoot: string
let workerPath: string
const roots: string[] = []
const clients: ProfileStateWriteWorkerClient[] = []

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
  await Promise.all(clients.splice(0).map((client) => client.close().catch(() => {})))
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
