import type * as NodeFsPromises from 'node:fs/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsMock = vi.hoisted(() => {
  let actualWrite: typeof NodeFsPromises.writeFile | undefined
  let actualRename: typeof NodeFsPromises.rename | undefined
  let actualRm: typeof NodeFsPromises.rm | undefined
  let onAsyncFinish: (() => void) | undefined
  const mock = vi.fn<typeof NodeFsPromises.writeFile>()
  const rename: typeof NodeFsPromises.rename = async (...args) => {
    try {
      if (!actualRename) {
        throw new Error('node:fs/promises mock not initialized')
      }
      return await actualRename(...args)
    } finally {
      onAsyncFinish?.()
    }
  }
  const rm: typeof NodeFsPromises.rm = async (...args) => {
    try {
      if (!actualRm) {
        throw new Error('node:fs/promises mock not initialized')
      }
      return await actualRm(...args)
    } finally {
      onAsyncFinish?.()
    }
  }
  return {
    mock,
    rename,
    rm,
    setActual(actual: typeof NodeFsPromises): void {
      actualWrite = actual.writeFile
      actualRename = actual.rename
      actualRm = actual.rm
      mock.mockImplementation(actualWrite)
    },
    resetToActual(): void {
      onAsyncFinish = undefined
      mock.mockReset()
      if (actualWrite) {
        mock.mockImplementation(actualWrite)
      }
    },
    waitForFinish(): Promise<void> {
      return new Promise<void>((resolve) => {
        onAsyncFinish = resolve
      })
    },
    callActual(
      ...args: Parameters<typeof NodeFsPromises.writeFile>
    ): ReturnType<typeof NodeFsPromises.writeFile> {
      if (!actualWrite) {
        throw new Error('node:fs/promises mock not initialized')
      }
      return actualWrite(...args)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  fsMock.setActual(actual)
  return { ...actual, writeFile: fsMock.mock, rename: fsMock.rename, rm: fsMock.rm }
})

import { PerServerJsonFile } from './per-server-json-file'

const FILE_NAME = 'test-overlay.json'

function parseEntries(raw: unknown): Map<string, { value: number }> {
  const map = new Map<string, { value: number }>()
  if (raw && typeof raw === 'object' && 'servers' in raw) {
    const servers = raw.servers
    if (servers && typeof servers === 'object') {
      for (const [k, v] of Object.entries(servers)) {
        if (v && typeof v === 'object' && 'value' in v && typeof v.value === 'number') {
          map.set(k, { value: v.value })
        }
      }
    }
  }
  return map
}

describe('PerServerJsonFile write durability', () => {
  let dir: string

  beforeEach(() => {
    fsMock.resetToActual()
    dir = mkdtempSync(join(tmpdir(), 'orca-per-server-json-'))
  })

  afterEach(() => {
    fsMock.resetToActual()
    rmSync(dir, { recursive: true, force: true })
  })

  it('re-marks dirty and re-arms the save timer when an async write fails', async () => {
    const file = new PerServerJsonFile(FILE_NAME, 1, parseEntries, 20)
    file.initialize(dir)
    await file.ready()

    fsMock.mock.mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    file.entries.set('env-1', { value: 42 })
    file.scheduleSave()

    await vi.waitFor(
      () => {
        expect(existsSync(join(dir, FILE_NAME))).toBe(true)
      },
      { timeout: 1_000, interval: 10 }
    )
    expect(fsMock.mock).toHaveBeenCalledTimes(2)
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
    let releaseAsyncWrite = (): Promise<void> => Promise.resolve()
    fsMock.mock.mockImplementationOnce(
      (...args) =>
        new Promise<void>((resolve, reject) => {
          markEntered()
          releaseAsyncWrite = () => {
            const p = fsMock.callActual(...args)
            void p.then(resolve, reject)
            return p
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

    await releaseAsyncWrite()
    await Promise.resolve()
    expect(JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf8'))).toEqual({
      version: 1,
      servers: { 'env-1': { value: 7 } }
    })
    file.dispose()
  })

  it('dispose closes the writer in finally even when flushSync throws', async () => {
    const targetPath = join(dir, FILE_NAME)
    mkdirSync(targetPath)

    const file = new PerServerJsonFile(FILE_NAME, 1, parseEntries, 10)
    file.initialize(dir)
    await file.ready()

    let markEntered = (): void => {}
    const writeEntered = new Promise<void>((resolve) => {
      markEntered = resolve
    })
    let releaseAsyncWrite = (): Promise<void> => Promise.resolve()
    fsMock.mock.mockImplementationOnce(
      (...args) =>
        new Promise<void>((resolve, reject) => {
          markEntered()
          releaseAsyncWrite = () => {
            const p = fsMock.callActual(...args)
            void p.then(resolve, reject)
            return p
          }
        })
    )

    file.entries.set('env-1', { value: 9 })
    file.scheduleSave()
    await writeEntered

    // flushSync fails with EISDIR because targetPath is a directory; dispose must still close the writer.
    expect(() => file.dispose()).toThrow()

    // Even if the blocking directory is removed before the in-flight async write finishes, it must not publish.
    rmSync(targetPath, { recursive: true, force: true })
    const finished = fsMock.waitForFinish()
    await releaseAsyncWrite()
    await finished
    expect(existsSync(targetPath)).toBe(false)
  })
})
