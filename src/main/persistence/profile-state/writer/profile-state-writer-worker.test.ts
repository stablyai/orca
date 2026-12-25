import { build } from 'esbuild'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'

import { openProfileStateDatabase } from '../database/profile-state-database'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import { ProfileStateIdleWriterStop } from './profile-state-idle-writer-stop'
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

  it('commits automation run deltas and split-domain patches atomically in one write-automation command', async () => {
    const f = fixture()
    const client = clientFor(f.initialization)
    await client.ready
    expect(
      await client.writeSerializedDomains([
        {
          domain: 'workspaceSession',
          payload: JSON.stringify({
            activeTabId: 'tab-1',
            tabsByWorktree: { wt1: [{ id: 'tab-1' }] }
          })
        }
      ])
    ).toBe(2)
    expect(
      await client.writeSerializedAutomationRuns(
        [],
        [{ id: 'run-atomic', output: 'done' }],
        [
          {
            domain: 'workspaceSession',
            operations: [{ kind: 'set', path: ['activeTabId'], payload: '"tab-2"' }]
          }
        ]
      )
    ).toBe(3)
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({
      settings: { theme: 'dark' },
      workspaceSession: { activeTabId: 'tab-2', tabsByWorktree: { wt1: [{ id: 'tab-1' }] } },
      automationRuns: [{ id: 'run-atomic', output: 'done' }]
    })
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

  it.each(['profile-state-writer-exit', 'wal-shm-unsupported'])(
    'stops admitting edits and reports once on a permanent lazy start failure (%s)',
    async (code) => {
      const f = fixture()
      const failures: Error[] = []
      const failingWorker =
        code === 'profile-state-writer-exit'
          ? script(f.root, 'process.exit(17)')
          : script(
              f.root,
              `require('node:worker_threads').parentPort.postMessage({
                id: 0, ok: false, error: {
                  code: 'wal-shm-unsupported', message: 'Open failed', outcome: 'known-failure',
                  cause: { message: 'disk I/O error', errcode: 5386 }
                }
              })`
            )
      const authority = new ProfileStateWorkerAuthority(f.initialization, {
        workerPath: failingWorker,
        onFailure: (error) => failures.push(error)
      })
      try {
        const write = () => authority.writeSerializedState(Buffer.from('{}'))
        await expect(write()).rejects.toMatchObject({ code })
        expect(() => authority.assertWritable()).toThrow(failures[0])
        await expect(write()).rejects.toBe(failures[0])
        expect(failures).toHaveLength(1)
      } finally {
        await authority.close()
      }
    }
  )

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

  it('saves again when an idle writer that could not reopen its shared memory gets disk space back', async () => {
    const f = fixture()
    const worker = script(f.root, `require(${JSON.stringify(workerPath)})`)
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
    const authority = new ProfileStateWorkerAuthority(f.initialization, {
      workerPath: worker,
      writerIdleStopMs: 0,
      onFailure: (error) => failures.push(error)
    })
    try {
      const write = (payload: string) =>
        authority.writeSerializedDomains([{ domain: 'settings', payload }])
      await write('{"before":true}')
      await closeFinished.promise
      writeFileSync(
        worker,
        `require('node:worker_threads').parentPort.postMessage({
          id: 0, ok: false, error: {
            code: 'wal-shm-unsupported', message: 'Open failed', outcome: 'known-failure',
            cause: { message: 'disk I/O error', errcode: 4874 }
          }
        })`
      )
      await expect(write('{"lost":true}')).rejects.toMatchObject({ code: 'wal-shm-unsupported' })
      writeFileSync(worker, `require(${JSON.stringify(workerPath)})`)
      await write('{"after":true}')
      expect(failures).toEqual([])
      expect(readState(f.path, f.profileId)).toEqual({ settings: { after: true } })
    } finally {
      closeSpy.mockRestore()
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

  it('keeps assertWritable valid and reopens cleanly during an in-flight idle stop', async () => {
    const f = fixture()
    const originalClose = ProfileStateWriteWorkerClient.prototype.close
    const closeStarted = Promise.withResolvers<void>()
    const closeSpy = vi
      .spyOn(ProfileStateWriteWorkerClient.prototype, 'close')
      .mockImplementation(function (this: ProfileStateWriteWorkerClient, options) {
        const closing = originalClose.call(this, options)
        closeStarted.resolve()
        return closing
      })
    try {
      const authority = new ProfileStateWorkerAuthority(f.initialization, {
        workerPath,
        writerIdleStopMs: 0
      })
      await authority.writeSerializedDomains([{ domain: 'settings', payload: '{"before":true}' }])
      await closeStarted.promise
      expect(() => authority.assertWritable()).not.toThrow()
      const write = authority.writeSerializedDomains([
        { domain: 'settings', payload: '{"reopened":true}' }
      ])
      await Promise.all([write, authority.close()])
      expect(readState(f.path, f.profileId)).toEqual({ settings: { reopened: true } })
    } finally {
      closeSpy.mockRestore()
    }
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

  it('adaptively extends idle stop after repeated short reopens and restores fast stop after sustained idle', () => {
    let now = 0
    const idleStop = new ProfileStateIdleWriterStop({
      delay: () => 45_000,
      maxDelay: () => 120_000,
      now: () => now,
      getWriter: () => null,
      shouldSchedule: () => false,
      stop: () => {}
    })
    expect(idleStop.effectiveDelayMs()).toBe(45_000)

    now = 45_000
    idleStop.recordIdleStop()
    now = 60_000
    idleStop.recordReopen()
    expect(idleStop.effectiveDelayMs()).toBe(45_000)

    now = 105_000
    idleStop.recordIdleStop()
    now = 120_000
    idleStop.recordReopen()
    expect(idleStop.effectiveDelayMs()).toBe(75_000)

    // 150 s elapsed since last activity at 120_000 decays back to 45 s.
    now = 195_000
    idleStop.recordIdleStop()
    now = 270_000
    idleStop.recordReopen()
    expect(idleStop.effectiveDelayMs()).toBe(45_000)

    // Delayed timer firing at 150 s + cancel() during async close must retain the original activity time.
    vi.useFakeTimers()
    try {
      let stopped = false
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: schedule() only checks writer truthiness.
      const fakeWriter = {} as ProfileStateWriteWorkerClient
      now = 1_000_000
      const delayedStop = new ProfileStateIdleWriterStop({
        delay: () => 45_000,
        maxDelay: () => 120_000,
        now: () => now,
        getWriter: () => fakeWriter,
        shouldSchedule: () => false,
        stop: () => {
          stopped = true
        }
      })
      delayedStop.recordIdleStop()
      now = 1_015_000
      delayedStop.recordReopen()
      delayedStop.schedule()
      // Timer fires late at +150 s; command arrives during async close and calls cancel() before recordIdleStop().
      now = 1_165_000
      vi.advanceTimersByTime(45_000)
      expect(stopped).toBe(true)
      delayedStop.cancel()
      now = 1_165_010
      delayedStop.recordIdleStop()
      now = 1_165_020
      delayedStop.recordReopen()
      expect(delayedStop.effectiveDelayMs()).toBe(45_000)
    } finally {
      vi.useRealTimers()
    }
  })
})
