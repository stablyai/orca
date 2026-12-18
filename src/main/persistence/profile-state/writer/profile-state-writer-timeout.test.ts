import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import {
  PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS,
  resolveProfileStateWriterRequestTimeoutMs
} from './profile-state-writer-request'

const directories: string[] = []
const clients: ProfileStateWriteWorkerClient[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const client of clients.splice(0)) {
    void client.abort().catch(() => {})
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function silentWorker(revision: number): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-writer-timeout-'))
  directories.push(directory)
  const workerPath = join(directory, 'silent-worker.cjs')
  writeFileSync(
    workerPath,
    `const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ id: 0, ok: true, revision: ${revision} })
parentPort.on('message', () => {})`
  )
  return workerPath
}

describe('profile state writer request timeout', () => {
  it('faults a live writer that never replies so saving failure is reported', async () => {
    const failures: Error[] = []
    const configuredTimeoutMs = resolveProfileStateWriterRequestTimeoutMs()
    const client = new ProfileStateWriteWorkerClient(
      { databasePath: '/unused/profile-state.db', profileId: 'profile', revision: 4 },
      {
        workerPath: silentWorker(4),
        requestTimeoutMs: Math.min(configuredTimeoutMs, 50),
        onFailure: (error) => failures.push(error)
      }
    )
    clients.push(client)
    await client.ready

    const settled = await client
      .writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
      .catch((error: unknown) => error)
    expect(settled).toMatchObject({
      code: 'profile-state-writer-timeout',
      outcome: 'indeterminate'
    })
    expect(failures).toHaveLength(1)
    expect(instanceofProfileStateWriterError(failures[0], 'profile-state-writer-timeout')).toBe(
      true
    )
  })

  it('uses the documented default and honors a positive environment override', () => {
    expect(resolveProfileStateWriterRequestTimeoutMs({})).toBe(
      PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS
    )
    expect(
      resolveProfileStateWriterRequestTimeoutMs({
        ORCA_PROFILE_WRITER_REQUEST_TIMEOUT_MS: '1500'
      })
    ).toBe(1_500)
    expect(
      resolveProfileStateWriterRequestTimeoutMs({
        ORCA_PROFILE_WRITER_REQUEST_TIMEOUT_MS: 'nope'
      })
    ).toBe(PROFILE_STATE_WRITER_REQUEST_TIMEOUT_MS)
  })
})

function instanceofProfileStateWriterError(error: Error, code: string): boolean {
  return 'code' in error && error.code === code
}
