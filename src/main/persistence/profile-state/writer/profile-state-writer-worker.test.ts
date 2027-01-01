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
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import { profileStateWriterFailureOutcome } from './profile-state-writer-errors'
import { ProfileStateWorkerAuthority } from '../profile-state-worker-authority'
import { Store } from '../../loading-store/store'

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
