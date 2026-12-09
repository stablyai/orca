import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'

import { openProfileStateDatabase } from '../database/profile-state-database'
import { readProfileStateSnapshot } from '../documents/profile-state-documents'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import { profileStateWriterFailureOutcome } from './profile-state-writer-errors'
import {
  prewarmProfileStateWriterThread,
  takePrewarmedProfileStateWriterThread
} from './profile-state-writer-prewarm'
import { ProfileStateWorkerAuthority } from '../profile-state-worker-authority'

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

  it('adopts a prewarmed thread, initializing it with its first message', async () => {
    const f = fixture()
    prewarmProfileStateWriterThread(workerPath)
    const client = clientFor(f.initialization)
    await client.ready
    await client.writeCompleteSerializedDomains([
      { domain: 'settings', payload: '{"theme":"light"}' }
    ])
    // The thread was consumed, not left for a later writer.
    expect(takePrewarmedProfileStateWriterThread(workerPath)).toBeNull()
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'light' } })
  })

  it('discards a prewarmed thread for another entry and starts its own', async () => {
    const f = fixture()
    const other = script(
      f.root,
      "require('node:worker_threads').parentPort.on('message', () => {})"
    )
    prewarmProfileStateWriterThread(other)
    const client = clientFor(f.initialization)
    await client.ready
    await client.writeCompleteSerializedDomains([
      { domain: 'settings', payload: '{"theme":"light"}' }
    ])
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'light' } })
  })

  it('does not adopt a prewarmed thread that has died', async () => {
    const f = fixture()
    const dying = script(f.root, 'process.exit(3)')
    prewarmProfileStateWriterThread(dying)
    // ast-grep-ignore: test-no-real-time-wait -- the thread's exit is only observable through the prewarm slot's private listener, and taking the slot ends the test.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(takePrewarmedProfileStateWriterThread(dying)).toBeNull()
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
      await authority.ready
      await closeStarted.promise
      expect(() => authority.assertWritable()).not.toThrow()
      await authority.writeSerializedDomains([{ domain: 'settings', payload: '{"reopened":true}' }])
      await authority.close()
      expect(readState(f.path, f.profileId)).toEqual({ settings: { reopened: true } })
    } finally {
      closeSpy.mockRestore()
    }
  })
})
