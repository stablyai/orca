import type * as NodeFsPromises from 'node:fs/promises'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const writeFileMock = vi.hoisted(() => ({ fn: vi.fn<typeof NodeFsPromises.writeFile>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  writeFileMock.fn.mockImplementation(actual.writeFile)
  return { ...actual, writeFile: writeFileMock.fn }
})

import { PerServerJsonFile } from './per-server-json-file'

const FILE_NAME = 'test-overlay.json'

function parseEntries(raw: unknown): Map<string, { value: number }> {
  const map = new Map<string, { value: number }>()
  if (raw && typeof raw === 'object' && 'servers' in raw) {
    const servers = (raw as { servers: Record<string, { value: number }> }).servers
    for (const [k, v] of Object.entries(servers)) {
      map.set(k, v)
    }
  }
  return map
}

describe('PerServerJsonFile write durability', () => {
  let dir: string
  let actualWriteFile: typeof NodeFsPromises.writeFile

  beforeEach(async () => {
    const actual = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
    actualWriteFile = actual.writeFile
    writeFileMock.fn.mockImplementation(actualWriteFile)
    dir = mkdtempSync(join(tmpdir(), 'orca-per-server-json-'))
  })

  afterEach(() => {
    writeFileMock.fn.mockReset()
    rmSync(dir, { recursive: true, force: true })
  })

  it('re-marks dirty and re-arms the save timer when an async write fails', async () => {
    const file = new PerServerJsonFile(FILE_NAME, 1, parseEntries, 20)
    file.initialize(dir)
    await file.ready()

    writeFileMock.fn.mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    file.entries.set('env-1', { value: 42 })
    file.scheduleSave()

    await vi.waitFor(
      () => {
        expect(existsSync(join(dir, FILE_NAME))).toBe(true)
      },
      { timeout: 1_000, interval: 10 }
    )
    expect(writeFileMock.fn).toHaveBeenCalledTimes(2)
    const persisted = JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf8'))
    expect(persisted).toEqual({ version: 1, servers: { 'env-1': { value: 42 } } })
    file.dispose()
  })

  it('flushSync supersedes an in-flight async write instead of skipping it', async () => {
    const file = new PerServerJsonFile(FILE_NAME, 1, parseEntries, 10)
    file.initialize(dir)
    await file.ready()

    let markEntered = (): void => {}
    const writeEntered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    let releaseAsyncWrite = (): void => {}
    writeFileMock.fn.mockImplementationOnce(
      (...args) =>
        new Promise<void>((resolve, reject) => {
          markEntered()
          releaseAsyncWrite = () => {
            void actualWriteFile(...args).then(resolve, reject)
          }
        })
    )

    file.entries.set('env-1', { value: 7 })
    file.scheduleSave()
    await writeEntered
    expect(existsSync(join(dir, FILE_NAME))).toBe(false)

    // Quit flush runs while the async write is still in flight; it must persist synchronously now.
    file.flushSync()
    const persisted = JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf8'))
    expect(persisted).toEqual({ version: 1, servers: { 'env-1': { value: 7 } } })

    releaseAsyncWrite()
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    expect(JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf8'))).toEqual({
      version: 1,
      servers: { 'env-1': { value: 7 } }
    })
    file.dispose()
  })
})
