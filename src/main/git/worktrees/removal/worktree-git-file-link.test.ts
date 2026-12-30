import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { stat } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkWorktreeFolder } from './worktree-git-file-link'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, stat: vi.fn(actual.stat), readFile: vi.fn(actual.readFile) }
})

const errno = (code: string): Error => Object.assign(new Error(code), { code })

describe('checkWorktreeFolder', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'worktree-folder-check-'))
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('is missing only when nothing is at the path', async () => {
    expect(await checkWorktreeFolder(join(root, 'gone'))).toEqual({ state: 'missing' })
    writeFileSync(join(root, 'file'), '')
    expect(await checkWorktreeFolder(join(root, 'file', 'wt'))).toEqual({ state: 'missing' })
  })

  it.each(['EACCES', 'EPERM', 'EIO', 'EBUSY', 'UNKNOWN'])(
    'is unreadable, not missing, when stat fails with %s',
    async (code) => {
      vi.mocked(stat).mockRejectedValueOnce(errno(code))
      expect(await checkWorktreeFolder(root)).toEqual({ state: 'unreadable' })
    }
  )
})
