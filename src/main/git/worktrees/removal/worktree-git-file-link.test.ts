import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { readFile, stat } from 'node:fs/promises'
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

  it('reads the gitdir link of a linked worktree', async () => {
    writeFileSync(join(root, '.git'), 'gitdir: /src/app/.git/worktrees/wt\n')
    expect(await checkWorktreeFolder(root)).toEqual({
      state: 'present',
      link: '/src/app/.git/worktrees/wt'
    })
  })

  it('has no link when the folder has no .git file, or a .git folder', async () => {
    expect(await checkWorktreeFolder(root)).toEqual({ state: 'present', link: null })
    mkdirSync(join(root, '.git'))
    expect(await checkWorktreeFolder(root)).toEqual({ state: 'present', link: null })
  })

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

  it.each(['EACCES', 'EPERM', 'EIO'])(
    'is unreadable when its .git file fails with %s',
    async (code) => {
      vi.mocked(readFile).mockRejectedValueOnce(errno(code))
      expect(await checkWorktreeFolder(root)).toEqual({ state: 'unreadable' })
    }
  )

  // POSIX permission bits only; root reads through them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'is unreadable when a parent folder denies access',
    async () => {
      mkdirSync(join(root, 'locked', 'wt'), { recursive: true })
      chmodSync(join(root, 'locked'), 0)
      try {
        expect(await checkWorktreeFolder(join(root, 'locked', 'wt'))).toEqual({
          state: 'unreadable'
        })
      } finally {
        chmodSync(join(root, 'locked'), 0o755)
      }
    }
  )
})
