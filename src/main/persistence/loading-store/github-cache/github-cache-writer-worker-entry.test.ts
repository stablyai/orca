import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as GitHubCacheDatabase from './github-cache-database'
import { readGitHubCacheDatabase } from './github-cache-database'
import { writeGitHubCacheRowsInWorker } from './github-cache-writer-worker-entry'

const { openSpy } = vi.hoisted(() => ({ openSpy: vi.fn() }))

vi.mock('./github-cache-database', async (importOriginal) => {
  const actual = await importOriginal<typeof GitHubCacheDatabase>()
  openSpy.mockImplementation(actual.openGitHubCacheRows)
  return { ...actual, openGitHubCacheRows: openSpy }
})

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function dataFile(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-github-cache-writer-'))
  directories.push(directory)
  return join(directory, 'orca-data.json')
}

describe('writeGitHubCacheRowsInWorker', () => {
  it('commits rows that the next startup read restores', () => {
    const file = dataFile()

    const response = writeGitHubCacheRowsInWorker({
      id: 7,
      dataFile: file,
      rows: [{ key: 'pr\u0000o/r#1', json: '{"fetchedAt":1}' }],
      busyTimeoutMs: 25,
      importedLegacyFileHash: null
    })

    expect(response).toEqual({ id: 7, ok: true })
    expect(readGitHubCacheDatabase(file).cache).toEqual({
      pr: { 'o/r#1': { fetchedAt: 1 } },
      issue: {}
    })
  })

  it('opens a per-save connection with no checkpoint thread to outlive the answer', () => {
    const file = dataFile()

    writeGitHubCacheRowsInWorker({
      id: 9,
      dataFile: file,
      rows: [],
      busyTimeoutMs: 25,
      importedLegacyFileHash: null
    })

    const [, connection] = openSpy.mock.lastCall ?? []
    expect(connection.holdConnection).toBe(false)
    expect(connection.walCheckpoints.available(file)).toBe(false)
  })

  it('answers a failed save instead of throwing out of the worker', () => {
    const file = dataFile()
    // A file where the profile directory belongs: the save cannot reach the database.
    rmSync(join(file, '..'), { recursive: true })
    writeFileSync(join(file, '..'), 'not a directory')

    const response = writeGitHubCacheRowsInWorker({
      id: 8,
      dataFile: file,
      rows: [],
      busyTimeoutMs: 25,
      importedLegacyFileHash: null
    })

    expect(response).toMatchObject({ id: 8, ok: false, busy: false })
  })
})
