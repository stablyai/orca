import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findOpenFiles } from './open-file-check'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-open-file-check-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('findOpenFiles', () => {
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
