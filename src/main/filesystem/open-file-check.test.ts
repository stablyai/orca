import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findOpenFiles } from './open-file-check'

const lookups = vi.hoisted(() => ({ count: 0, stats: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const realpath = vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
    lookups.count += 1
    return actual.realpath(...args)
  })
  const lstat = vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
    lookups.stats += 1
    return actual.lstat(...args)
  })
  const fs = { ...actual, realpath, lstat }
  return { ...fs, default: fs }
})
// When faked: lsof answering only once its run is aborted, as a hung one would.
const lsof = vi.hoisted(() => {
  const state: { fake: boolean; signal: AbortSignal | null } = { fake: false, signal: null }
  return state
})
vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  const runProcess = vi.fn((...args: Parameters<typeof actual.runProcess>) => {
    const [spec] = args
    if (!lsof.fake) {
      return actual.runProcess(...args)
    }
    lsof.signal = spec.signal ?? null
    return new Promise<Awaited<ReturnType<typeof actual.runProcess>>>((resolve) => {
      spec.signal?.addEventListener('abort', () =>
        resolve({ code: null, signal: 'SIGTERM', stdout: '', stderr: '', timedOut: false })
      )
    })
  })
  return { ...actual, runProcess }
})

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-open-file-check-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('findOpenFiles', () => {
  it('looks up nothing more once its caller stops', async () => {
    const files = ['a', 'b', 'c'].map((name) => join(root, `${name}.jsonl`))
    files.forEach((path) => writeFileSync(path, 'x'))
    lookups.count = 0

    lookups.stats = 0
    expect(await findOpenFiles(files, { shouldStop: () => lookups.count >= 1 })).toBeNull()
    expect([lookups.count, lookups.stats]).toEqual([1, 0])
  })

  it('kills a running lsof when its caller stops (macOS)', async () => {
    const file = join(root, 'a.jsonl')
    writeFileSync(file, 'x')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    lsof.fake = true
    try {
      const stop = new AbortController()
      const answer = findOpenFiles([file], { signal: stop.signal })
      await vi.waitFor(() => expect(lsof.signal).not.toBeNull())
      stop.abort()

      expect(await answer).toBeNull()
      expect(lsof.signal?.aborted).toBe(true)
    } finally {
      lsof.fake = false
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it.runIf(process.platform === 'darwin' || process.platform === 'win32')(
    'finds a file a process holds open, and counts one with another name as open',
    async () => {
      const held = join(root, 'held.jsonl')
      const closed = join(root, 'closed.jsonl')
      const linked = join(root, 'linked.jsonl')
      for (const path of [held, closed, linked]) {
        writeFileSync(path, 'x')
      }
      linkSync(linked, join(root, 'other-name.jsonl'))
      const handle = await open(held, 'r')
      try {
        const found = await findOpenFiles([held, closed, linked, join(root, 'gone.jsonl')])
        expect(found && [...found].sort()).toEqual([held, linked].sort())
      } finally {
        await handle.close()
      }
      expect(await findOpenFiles([held, closed])).toEqual(new Set())
    }
  )

  it('never answers "not open" on Windows under Bun', async () => {
    const file = join(root, 'file.jsonl')
    writeFileSync(file, 'x')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    const bun = Object.getOwnPropertyDescriptor(process.versions, 'bun')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    Object.defineProperty(process.versions, 'bun', { value: '1.4.4', configurable: true })
    try {
      expect(await findOpenFiles([file])).toBeNull()
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
      if (bun) {
        Object.defineProperty(process.versions, 'bun', bun)
      } else {
        Reflect.deleteProperty(process.versions, 'bun')
      }
    }
  })

  it.runIf(process.platform === 'linux')('never answers "not open" on Linux', async () => {
    const file = join(root, 'file.jsonl')
    writeFileSync(file, 'x')
    expect(await findOpenFiles([file])).toBeNull()
  })
})
