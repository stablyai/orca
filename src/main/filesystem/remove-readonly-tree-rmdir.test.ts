import { rmSync } from 'node:fs'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

// Simulate the Windows quirk where rmdir reports ENOENT even though the path
// still exists (e.g. the directory was replaced by a file).
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rmdir: vi.fn(async () => {
      const error: NodeJS.ErrnoException = new Error('ENOENT: no such file or directory, rmdir')
      error.code = 'ENOENT'
      throw error
    })
  }
})

const { removeReadonlyTree } = await import('./remove-readonly-tree')

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe('removeReadonlyTree rmdir ENOENT reconciliation', () => {
  it('does not report success when rmdir says ENOENT but the path still exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-rmdir-quirk-'))
    roots.push(root)
    await mkdir(join(root, 'child'), { recursive: true })
    await writeFile(join(root, 'child', 'f.txt'), 'x')

    await expect(removeReadonlyTree(root)).rejects.toMatchObject({ code: 'ENOENT' })
    // The tree is still on disk for the next sweep; nothing was falsely reported.
    await expect(stat(root)).resolves.toBeDefined()
  })
})
