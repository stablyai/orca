import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findOpenFiles } from './open-file-check'

const lookups = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const realpath = vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
    lookups.count += 1
    return actual.realpath(...args)
  })
  return { ...actual, realpath, default: { ...actual, realpath } }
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

    expect(await findOpenFiles(files, { shouldStop: () => lookups.count >= 1 })).toBeNull()
    expect(lookups.count).toBe(1)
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

  it.runIf(process.platform === 'linux')('never answers "not open" on Linux', async () => {
    const file = join(root, 'file.jsonl')
    writeFileSync(file, 'x')
    expect(await findOpenFiles([file])).toBeNull()
  })
})
