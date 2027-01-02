import { build } from 'esbuild'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'

import { createLocalFileSink } from '../../../observability/local-file-sink'
import { setActiveSink } from '../../../observability/tracer'
import { getCrashBreadcrumbSnapshot } from '../../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import Database from '../../../sqlite/sync-database'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import {
  ProfileStateRevisionConflictError,
  ProfileStateDocumentCorruptionError
} from '../documents/profile-state-document-validation'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import {
  ProfileStateWriterError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'
import { ProfileStateWorkerAuthority } from '../profile-state-worker-authority'
import { Store } from '../../loading-store/store'
import { classifyProfileSaveStuckReason } from '../../loading-store/profile-writing/profile-save-stuck-report'
import { profileSaveStuckSchema } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import { commonPropsSchema } from '#shared/telemetry/telemetry-event-classification'

const capturedTelemetry: { event: string; properties: Record<string, unknown> }[] = []

class FakePostHog {
  optedOut = false
  optOut = () => Promise.resolve().then(() => void (this.optedOut = true))
  optIn = () => Promise.resolve().then(() => void (this.optedOut = false))
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
  capture(msg: { event: string; properties: Record<string, unknown> }): void {
    if (!this.optedOut) {
      capturedTelemetry.push(msg)
    }
  }
  on = () => () => {}
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

let bundleRoot: string
let workerPath: string
const roots: string[] = []
const clients: ProfileStateWriteWorkerClient[] = []

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-writer-bundle-'))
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-writer-'))
  roots.push(root)
  const path = join(root, 'profile-state.db')
  const profileId = 'writer-test'
  const db = openProfileStateDatabase(path, profileId)
  db.db.close()
  const authority = new ProfileStateSqliteAuthority(path, profileId)
  authority.readInitialState().takeParsedState?.()
  authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
  const initialization = authority.retireForWorker()
  return { root, path, profileId, authority, initialization }
}

function clientFor(
  initialization: ReturnType<typeof fixture>['initialization'],
  path = workerPath,
  slowWarningMs = 5000
) {
  const client = new ProfileStateWriteWorkerClient(initialization, {
    workerPath: path,
    slowWarningMs
  })
  clients.push(client)
  return client
}

function readState(path: string, profileId: string): unknown {
  const db = openProfileStateDatabase(path, profileId)
  try {
    return JSON.parse(readProfileStateSnapshot(db.db).json)
  } finally {
    db.db.close()
  }
}

function script(root: string, source: string): string {
  const path = join(root, 'fault-worker.cjs')
  writeFileSync(path, source)
  return path
}

describe('persistent profile state write worker', () => {
  it.each([
    { owner: 'desktop', options: undefined },
    { owner: 'backend host', options: { desktopCoreOwner: 'backend' } }
  ] as const)(
    'reports stuck saves from the $owner at most twice a UTC day, free of user data',
    async ({ options }) => {
      const prevIdentity: unknown = Reflect.get(globalThis, 'ORCA_BUILD_IDENTITY')
      const prevKey: unknown = Reflect.get(globalThis, 'ORCA_POSTHOG_WRITE_KEY')
      const envKeys = ['CI', 'GITHUB_ACTIONS', 'DO_NOT_TRACK', 'ORCA_TELEMETRY_DISABLED']
      const savedEnv: Record<string, string | undefined> = {}
      for (const key of envKeys) {
        savedEnv[key] = process.env[key]
        delete process.env[key]
      }
      capturedTelemetry.length = 0
      Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', 'stable')
      Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
      vi.resetModules()

      const [
        { Store: FreshStore },
        { ProfileStateWorkerAuthority: FreshWorkerAuthority },
        telemetryClient,
        instanceLock,
        stuckReport
      ] = await Promise.all([
        import('../../loading-store/store'),
        import('../profile-state-worker-authority'),
        import('../../../telemetry/client'),
        import('../../../startup/profile-startup/desktop-profile-instance-lock'),
        import('../../loading-store/profile-writing/profile-save-stuck-report')
      ])

      const f = fixture()
      const authority = new FreshWorkerAuthority(f.initialization, { workerPath })
      await authority.assertCurrentRevision()
      const marker = 'private-user-secret-path'
      const store = new FreshStore({
        dataFile: join(f.root, 'orca-state.json'),
        profileStateAuthority: authority,
        initialAuthorityState: {
          authority,
          serializedState: JSON.stringify({
            settings: {
              theme: 'dark',
              telemetry: {
                optedIn: true,
                installId: '11111111-1111-4111-8111-111111111111',
                existedBeforeTelemetryRelease: false,
                sharingWasOff: false
              }
            }
          })
        }
      })
      instanceLock.setDesktopProfileTelemetryOwner(f.root)
      telemetryClient.initTelemetry(store, (start) => start(), options)
      await Promise.resolve()
      await Promise.resolve()

      const db = openProfileStateDatabase(f.path, f.profileId)
      let monoNow = 0
      let wallNow = Date.UTC(2026, 11, 20, 12, 0)
      const monoClock = vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
      const wallClock = vi.spyOn(Date, 'now').mockImplementation(() => wallNow)
      const settingsWrites = vi.spyOn(store.parts.preferences, 'updateSettings')
      let editIndex = 0
      const save = () => {
        store.updateSettings({ terminalFontFamily: `${marker}-${++editIndex}` })
        return store.flushPendingOrThrowAsync({ fullCheckpoint: true })
      }
      const stuckEvents = () => capturedTelemetry.filter((m) => m.event === 'profile_save_stuck')
      const corruptRow = (revision: number) =>
        db.db
          .prepare(
            "UPDATE profile_state_documents SET domain = ?, revision = ? WHERE domain = 'settings'"
          )
          .run(marker, revision)
      const restoreRow = (revision: number) =>
        db.db
          .prepare(
            "UPDATE profile_state_documents SET domain = 'settings', revision = ? WHERE domain = ?"
          )
          .run(revision, marker)

      try {
        // (a) Brief failure (<30s) followed by recovery sends nothing.
        corruptRow(7)
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        monoNow = 29_999
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents()).toHaveLength(0)
        restoreRow(1)
        await save()
        expect(stuckEvents()).toHaveLength(0)

        // (b) Repeated failure >=30s reports once per stuck episode and respects the daily rate limit (maxPerDay: 2).
        corruptRow(7)
        monoNow = 40_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents()).toHaveLength(0)
        monoNow = 70_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents().map((m) => m.properties.reason)).toEqual(['corrupt_document'])
        monoNow = 120_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents()).toHaveLength(1)

        // Second episode on the same UTC day reports; third episode is dropped by the daily cap.
        restoreRow(2)
        await save()
        corruptRow(8)
        monoNow = 130_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        monoNow = 160_000
        // Maintenance attempts a real save, so its failure counts too.
        await expect(store.beginProfileMaintenance()).rejects.toMatchObject({
          code: 'corrupt-document'
        })
        expect(stuckEvents().map((m) => m.properties.reason)).toEqual([
          'corrupt_document',
          'corrupt_document'
        ])

        restoreRow(3)
        await save()
        corruptRow(9)
        monoNow = 200_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        monoNow = 230_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents()).toHaveLength(2)

        // A clock set back a day does not refill the cap.
        wallNow = Date.UTC(2026, 11, 19, 12, 0)
        restoreRow(4)
        await save()
        corruptRow(10)
        monoNow = 240_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        monoNow = 270_000
        await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
        expect(stuckEvents()).toHaveLength(2)

        // (c) Next UTC day: a throwing mutation freezes saving and sends change_failed.
        wallNow = Date.UTC(2026, 11, 21, 0, 5)
        await expect(
          store.runDurableMutation(() => {
            throw new Error(`boom ${marker}`)
          })
        ).rejects.toThrow(`boom ${marker}`)
        expect(store.isWritesFrozen()).toBe(true)
        expect(stuckEvents().map((m) => m.properties.reason)).toEqual([
          'corrupt_document',
          'corrupt_document',
          'change_failed'
        ])

        // Rolling the clock back to day D after day D+1 opened cannot spend D+1's remaining slot.
        wallNow = Date.UTC(2026, 11, 20, 12, 0)
        stuckReport.reportProfileSaveStuck(() => 'corrupt_document')
        expect(stuckEvents()).toHaveLength(3)

        // Only the edits above wrote settings; reporting added none.
        expect(settingsWrites).toHaveBeenCalledTimes(editIndex)

        // (d) No sensitive fields or user text are attached; strict schema rejects extra keys.
        const serialized = JSON.stringify(stuckEvents())
        expect(serialized).not.toContain(marker)
        expect(serialized).not.toContain('boom')
        for (const msg of stuckEvents()) {
          const { reason, $process_person_profile: personProfile, ...rest } = msg.properties
          expect(personProfile).toBe(false)
          expect(commonPropsSchema.safeParse(rest).success).toBe(true)
          expect(profileSaveStuckSchema.safeParse({ reason }).success).toBe(true)
        }
        expect(
          profileSaveStuckSchema.safeParse({ reason: 'corrupt_document', path: marker }).success
        ).toBe(false)

        // Verify fixed-enum classification across remaining failure classes.
        expect(
          classifyProfileSaveStuckReason(new ProfileStateDocumentCorruptionError(marker, marker))
        ).toBe('corrupt_document')
        expect(classifyProfileSaveStuckReason(new ProfileStateRevisionConflictError(1, 2))).toBe(
          'revision_conflict'
        )
        expect(
          classifyProfileSaveStuckReason(
            new ProfileStateWriterError('SQLITE_FULL', 'full', 'known-failure', undefined, 13)
          )
        ).toBe('disk_full')
        expect(
          classifyProfileSaveStuckReason(
            new ProfileStateWriterError(
              'profile-state-write-failed',
              'err',
              'known-failure',
              undefined,
              517
            )
          )
        ).toBe('busy')
        expect(
          classifyProfileSaveStuckReason(
            new ProfileStateDatabaseOpenError(
              'unreadable',
              marker,
              Object.assign(new Error(marker), { errcode: 1032 })
            )
          )
        ).toBe('read_only')
        expect(
          classifyProfileSaveStuckReason(
            new ProfileStateWriterError(
              'profile-state-write-failed',
              'err',
              'known-failure',
              undefined,
              11
            )
          )
        ).toBe('sqlite_damaged')
        expect(classifyProfileSaveStuckReason(new Error(marker))).toBe('write_failed')
      } finally {
        monoClock.mockRestore()
        wallClock.mockRestore()
        await telemetryClient.shutdownTelemetry()
        instanceLock.setDesktopProfileTelemetryOwner(null)
        Reflect.set(globalThis, 'ORCA_BUILD_IDENTITY', prevIdentity)
        Reflect.set(globalThis, 'ORCA_POSTHOG_WRITE_KEY', prevKey)
        for (const key of envKeys) {
          if (savedEnv[key] === undefined) {
            delete process.env[key]
          } else {
            process.env[key] = savedEnv[key]
          }
        }
        db.db.close()
        await store.freezeWritesAsync().catch(() => {})
      }
    }
  )

  it('records ongoing refused saves without leaking payloads or corruption messages', async () => {
    const f = fixture()
    const authority = new ProfileStateWorkerAuthority(f.initialization, { workerPath })
    await authority.assertCurrentRevision()
    const store = new Store({
      dataFile: join(f.root, 'orca-state.json'),
      profileStateAuthority: authority,
      initialAuthorityState: { authority, serializedState: '{"settings":{"theme":"dark"}}' }
    })
    const db = openProfileStateDatabase(f.path, f.profileId)
    const marker = 'private-marker'
    const sink = createLocalFileSink({ filePath: join(f.root, 'trace.ndjson') })
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    setActiveSink(sink)
    try {
      db.db.exec("UPDATE profile_state_documents SET domain = 'bots', revision = 7")
      store.updateSettings({ terminalFontFamily: marker })
      const save = () => store.flushPendingOrThrowAsync({ fullCheckpoint: true })
      await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
      await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
      clock.mockReturnValue(11 * 60_000)
      await expect(save()).rejects.toMatchObject({ code: 'corrupt-document' })
      db.db.exec("UPDATE profile_state_documents SET domain = 'settings', revision = 1")
      await save()
      db.db
        .prepare(
          "UPDATE profile_state_documents SET domain = ?, payload = 'null' WHERE domain = 'settings'"
        )
        .run(marker)
      store.updateSettings({ terminalFontFamily: `${marker}2` })
      await expect(save()).rejects.toThrow(marker)
      await sink.flushAsync()
      const trace = readFileSync(sink.filePath, 'utf8')
      const records = getCrashBreadcrumbSnapshot().filter(
        (b) => b.name === 'profile_state_write_refused'
      )
      const refusal = {
        errorCode: 'corrupt-document',
        domain: 'bots',
        outcome: 'known-failure',
        actualRevision: 1,
        rowRevision: 7
      }
      expect(records.map((b) => b.data)).toMatchObject([refusal, refusal, { domain: 'unknown' }])
      expect(trace.match(/profile_state_write_refused/g)).toHaveLength(3)
      expect(trace + JSON.stringify(records)).not.toContain(marker)
    } finally {
      clock.mockRestore()
      setActiveSink(null)
      sink.close()
      db.db.close()
      await store.freezeWritesAsync().catch(() => {})
    }
  })

  it('keeps save timing and the thrown error unchanged by stuck-save reporting', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-writer-'))
    roots.push(root)
    const authority = new ProfileStateSqliteAuthority(join(root, 'profile-state.db'), 'writer-test')
    const store = new Store({
      dataFile: join(root, 'orca-state.json'),
      profileStateAuthority: authority,
      initialAuthorityState: { authority, serializedState: '{"settings":{"theme":"dark"}}' }
    })
    const { scheduling, writes } = store.parts
    scheduling.saveUserChangesAtOnce()
    await store.flushPendingOrThrowAsync()

    const failure: unknown = Object.create(null)
    const fail = () => {
      throw failure
    }
    let monoNow = 0
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow)
    const failingWrites = [
      vi.spyOn(authority, 'writeSerializedDomains').mockImplementation(fail),
      vi.spyOn(authority, 'writeCompleteSerializedDomains').mockImplementation(fail)
    ]
    const thrownBy = (run: () => void): unknown => {
      try {
        run()
      } catch (error) {
        return error
      }
      throw new Error('Expected the save to fail')
    }
    try {
      // A direct synchronous failure leaves the next change free to save at once.
      store.getSettings().terminalFontSize = 19
      expect(thrownBy(() => writes.flushOrThrow())).toBe(failure)
      expect(writes.maySaveAtOnce).toBe(true)
      monoNow = 30_000
      expect(thrownBy(() => writes.flushOrThrow())).toBe(failure)
      expect(writes.maySaveAtOnce).toBe(true)

      // A failed maintenance save makes the next change wait for the timer once saving reopens.
      await expect(store.beginProfileMaintenance()).rejects.toBe(failure)
      expect(writes.maySaveAtOnce).toBe(false)

      for (const write of failingWrites) {
        write.mockRestore()
      }
      await store.flushPendingOrThrowAsync()
      expect(writes.maySaveAtOnce).toBe(true)
    } finally {
      vi.restoreAllMocks()
      await store.freezeWritesAsync()
    }
  })

  it('commits full, selective, automation and byte payloads and releases the database', async () => {
    const f = fixture()
    const client = clientFor(f.initialization)
    await client.ready
    expect(
      await client.writeSerializedDomains([{ domain: 'ui', payload: '{"note":"hi \\ud800"}' }])
    ).toBe(2)
    const run = {
      id: 'run-1',
      output: 'first',
      toJSON() {
        return { id: this.id, output: this.output }
      }
    }
    const write = client.writeSerializedAutomationRuns([], [run])
    run.output = 'changed after capture'
    expect(await write).toBe(3)
    expect(readState(f.path, f.profileId)).toEqual({
      settings: { theme: 'dark' },
      ui: { note: 'hi \ud800' },
      automationRuns: [{ id: 'run-1', output: 'first' }]
    })
    expect(await client.writeSerializedState(Buffer.from('{"settings":{"theme":"light"}}'))).toBe(4)
    expect(await client.assertCurrentRevision()).toBe(4)
    await client.close()
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'light' } })
    rmSync(f.root, { recursive: true })
    expect(existsSync(f.root)).toBe(false)
  })

  it('reports post-commit worker death as indeterminate without replaying the committed write', async () => {
    const f = fixture()
    const crashAfterCommit = script(
      f.root,
      `
      const { MessagePort } = require('node:worker_threads')
      const send = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function(value, ...rest) {
        if (value?.id === 1 && value.ok) process.exit(13)
        return send.call(this, value, ...rest)
      }
      require(${JSON.stringify(workerPath)})
    `
    )
    const client = clientFor(f.initialization, crashAfterCommit)
    await client.ready
    const failure = await client
      .writeSerializedDomains([{ domain: 'settings', payload: '{"committed":true}' }])
      .catch((error: unknown) => error)
    expect(profileStateWriterFailureOutcome(failure)).toBe('indeterminate')
    await expect(client.assertCurrentRevision()).rejects.toBe(failure)
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { committed: true } })
  })

  it('recovers the prior committed revision after the worker exits inside a transaction', async () => {
    const f = fixture()
    const interruptedPath = join(f.root, 'interrupted-worker.cjs')
    await build({
      entryPoints: [
        resolve('src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts')
      ],
      outfile: interruptedPath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
      plugins: [
        {
          name: 'interrupt-transaction',
          setup(builder) {
            builder.onLoad({ filter: /profile-state-write-transaction\.ts$/ }, (args) => ({
              contents: readFileSync(args.path, 'utf8').replace(
                "db.exec('COMMIT')",
                'process.exit(17)'
              ),
              loader: 'ts'
            }))
          }
        }
      ]
    })
    const client = clientFor(f.initialization, interruptedPath)
    await client.ready
    const failure = await client
      .writeSerializedDomains([{ domain: 'settings', payload: '{"uncommitted":true}' }])
      .catch((error: unknown) => error)
    expect(profileStateWriterFailureOutcome(failure)).toBe('indeterminate')
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'dark' } })
  })

  async function interruptedAuthority(
    root: string,
    f: ReturnType<typeof fixture>,
    afterCommit: boolean,
    onFailure?: (error: Error) => void
  ) {
    const interruptedPath = join(root, 'interrupted-worker.cjs')
    const marker = JSON.stringify(join(root, 'interrupted-once'))
    const exitOnce = `if (!require('node:fs').existsSync(${marker})) { require('node:fs').writeFileSync(${marker}, ''); process.exit(17) }`
    await build({
      entryPoints: [
        resolve('src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts')
      ],
      outfile: interruptedPath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
      plugins: [
        {
          name: 'interrupt-first-transaction',
          setup(builder) {
            builder.onLoad({ filter: /profile-state-write-transaction\.ts$/ }, (args) => ({
              contents: readFileSync(args.path, 'utf8').replace(
                "db.exec('COMMIT')",
                afterCommit ? `db.exec('COMMIT'); ${exitOnce}` : `${exitOnce}; db.exec('COMMIT')`
              ),
              loader: 'ts'
            }))
          }
        }
      ]
    })
    const authority = new ProfileStateWorkerAuthority(f.initialization, {
      workerPath: interruptedPath,
      onFailure
    })
    await authority.ready
    const failure = await authority
      .writeSerializedDomains([{ domain: 'settings', payload: '{"interrupted":true}' }])
      .catch((error: unknown) => error)
    expect(profileStateWriterFailureOutcome(failure)).toBe('indeterminate')
    return authority
  }

  it('reopens after an indeterminate write only when the transaction did not commit', async () => {
    const rolledBack = fixture()
    const recovered = await interruptedAuthority(rolledBack.root, rolledBack, false)
    await expect(
      recovered.writeSerializedDomains([{ domain: 'settings', payload: '{"recovered":true}' }])
    ).resolves.toBeUndefined()
    await recovered.close()
    expect(readState(rolledBack.path, rolledBack.profileId)).toEqual({
      settings: { recovered: true }
    })

    const committed = fixture()
    const failures: Error[] = []
    const refused = await interruptedAuthority(committed.root, committed, true, (error) =>
      failures.push(error)
    )
    await expect(
      refused.writeSerializedDomains([{ domain: 'settings', payload: '{"overwrite":true}' }])
    ).rejects.toMatchObject({ code: 'profile-state-revision-conflict' })
    expect(failures.map(profileStateWriterFailureOutcome)).toEqual(['indeterminate'])
    await refused.close().catch(() => {})
    expect(readState(committed.path, committed.profileId)).toEqual({
      settings: { interrupted: true }
    })
  })

  it('keeps a contended first open retryable and clears the save delay after recovery', async () => {
    const f = fixture()
    const busy = script(
      f.root,
      `
      require('node:worker_threads').parentPort.postMessage({
        id: 0, ok: false, error: {
          code: 'unreadable', message: 'Open failed', outcome: 'known-failure',
          cause: { message: 'database is locked', errcode: 5 }
        }
      })
    `
    )
    const delays: boolean[] = []
    const authority = new ProfileStateWorkerAuthority(f.initialization, {
      workerPath: busy,
      onSaveDelayChanged: (delayed) => delays.push(delayed)
    })
    try {
      const write = () => authority.writeSerializedState(Buffer.from('{"settings":{"saved":true}}'))
      await expect(write()).rejects.toMatchObject({ code: 'unreadable' })
      expect(delays).toEqual([true])
      writeFileSync(busy, `require(${JSON.stringify(workerPath)})`)
      await write()
      expect(delays).toEqual([true, false])
      expect(readState(f.path, f.profileId)).toEqual({ settings: { saved: true } })
    } finally {
      await authority.close()
    }
  })

  it('fences the first lazy write against an intervening revision even during close', async () => {
    const f = fixture()
    const authority = new ProfileStateWorkerAuthority(f.initialization, { workerPath })
    const other = new ProfileStateSqliteAuthority(f.path, f.profileId)
    other.writeSerializedDomains([{ domain: 'settings', payload: '{"other":true}' }])
    other.close()
    const stale = authority.writeSerializedDomains([
      { domain: 'settings', payload: '{"stale":true}' }
    ])
    const closed = authority.close()
    await expect(stale).rejects.toMatchObject({ code: 'profile-state-revision-conflict' })
    await closed
    expect(readState(f.path, f.profileId)).toEqual({ settings: { other: true } })
  })

  it('falls back to in-process sqlite during Store flush when reopening the idle writer fails with missing bundle', async () => {
    const f = fixture()
    const ephemeralWorkerPath = join(f.root, 'ephemeral-writer.cjs')
    copyFileSync(workerPath, ephemeralWorkerPath)
    const originalClose = ProfileStateWriteWorkerClient.prototype.close
    const closeFinished = Promise.withResolvers<void>()
    const closeSpy = vi
      .spyOn(ProfileStateWriteWorkerClient.prototype, 'close')
      .mockImplementation(function (this: ProfileStateWriteWorkerClient, options) {
        const closing = originalClose.call(this, options)
        void closing.finally(() => closeFinished.resolve())
        return closing
      })
    const failures: Error[] = []
    let store: Store | undefined
    try {
      const authority = new ProfileStateWorkerAuthority(f.initialization, {
        workerPath: ephemeralWorkerPath,
        writerIdleStopMs: 0,
        onFailure: (error) => failures.push(error)
      })
      await authority.assertCurrentRevision()
      store = new Store({
        dataFile: join(f.root, 'orca-state.json'),
        profileStateAuthority: authority,
        initialAuthorityState: {
          authority,
          serializedState: '{"settings":{"theme":"dark"}}'
        }
      })
      await closeFinished.promise
      // Simulate app.asar replaced on disk while the idle writer was stopped.
      rmSync(ephemeralWorkerPath)

      store.updateSettings({ theme: 'light' })
      await store.flushPendingOrThrowAsync()
      store.updateSettings({ terminalFontSize: 16 })
      await store.flushPendingOrThrowAsync({ fullCheckpoint: true })
      expect(failures).toEqual([])
      await store.flushFinalOrThrowAsync()
      expect(readState(f.path, f.profileId)).toMatchObject({
        settings: { theme: 'light', terminalFontSize: 16 }
      })
    } finally {
      await store?.freezeWritesAsync().catch(() => {})
      closeSpy.mockRestore()
    }
  })

  it('still enforces the revision conflict fence when falling back to in-process sqlite after bundle removal', async () => {
    const f = fixture()
    const ephemeralWorkerPath = join(f.root, 'ephemeral-writer-conflict.cjs')
    copyFileSync(workerPath, ephemeralWorkerPath)
    const originalClose = ProfileStateWriteWorkerClient.prototype.close
    const closeFinished = Promise.withResolvers<void>()
    const closeSpy = vi
      .spyOn(ProfileStateWriteWorkerClient.prototype, 'close')
      .mockImplementation(function (this: ProfileStateWriteWorkerClient, options) {
        const closing = originalClose.call(this, options)
        void closing.finally(() => closeFinished.resolve())
        return closing
      })
    let store: Store | undefined
    try {
      const authority = new ProfileStateWorkerAuthority(f.initialization, {
        workerPath: ephemeralWorkerPath,
        writerIdleStopMs: 0
      })
      await authority.assertCurrentRevision()
      store = new Store({
        dataFile: join(f.root, 'orca-state.json'),
        profileStateAuthority: authority,
        initialAuthorityState: {
          authority,
          serializedState: '{"settings":{"theme":"dark"}}'
        }
      })
      await closeFinished.promise
      // Another process advances the database revision while the idle writer is stopped.
      const external = new ProfileStateSqliteAuthority(f.path, f.profileId)
      external.readInitialState().takeParsedState?.()
      external.writeSerializedDomains([{ domain: 'settings', payload: '{"external":true}' }])
      external.close()
      rmSync(ephemeralWorkerPath)

      store.updateSettings({ theme: 'light' })
      await expect(store.flushPendingOrThrowAsync()).rejects.toMatchObject({
        code: 'profile-state-revision-conflict'
      })
      await store.freezeWritesAsync()
      expect(readState(f.path, f.profileId)).toEqual({ settings: { external: true } })
    } finally {
      await store?.freezeWritesAsync().catch(() => {})
      closeSpy.mockRestore()
    }
  })

  it('reopens after a read-only write failure so the next save commits once', async (context) => {
    const f = fixture()
    chmodSync(f.path, 0o444)
    let blocksWrites = false
    const probe = new Database(f.path)
    try {
      probe.exec('UPDATE profile_state_meta SET value = value WHERE 0')
    } catch {
      blocksWrites = true
    } finally {
      probe.close()
    }
    if (!blocksWrites) {
      chmodSync(f.path, 0o644)
      context.skip()
    }

    const restoreWritable = (): void => {
      for (const path of [f.path, `${f.path}-wal`, `${f.path}-shm`]) {
        if (existsSync(path)) {
          chmodSync(path, 0o644)
        }
      }
    }
    const client = clientFor(f.initialization)
    try {
      await client.ready
      // Re-apply 0o444 after the initial normal open ran POSIX hardenSqliteDatabaseFiles.
      chmodSync(f.path, 0o444)
      await expect(
        client.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
      ).rejects.toMatchObject({ code: 'profile-state-write-failed' })
      // Writing the value already on disk succeeds via the read-only fallback; file stays 0o444 and revision stays 1.
      expect(
        await client.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
      ).toBe(1)
      await expect(
        client.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
      ).rejects.toMatchObject({ code: 'profile-state-write-failed' })
      expect(await client.assertCurrentRevision()).toBe(1)
      const readOnlyCheck = openProfileStateDatabaseReadOnly(f.path, f.profileId)
      try {
        expect(readProfileStateSnapshot(readOnlyCheck.db).revision).toBe(1)
      } finally {
        readOnlyCheck.db.close()
      }

      restoreWritable()
      expect(
        await client.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
      ).toBe(2)
      await client.close()
      const finalCheck = openProfileStateDatabaseReadOnly(f.path, f.profileId)
      try {
        const snapshot = readProfileStateSnapshot(finalCheck.db)
        expect(snapshot.revision).toBe(2)
        expect(JSON.parse(snapshot.json)).toEqual({ settings: { theme: 'light' } })
      } finally {
        finalCheck.db.close()
      }
    } finally {
      restoreWritable()
    }
  })
})
