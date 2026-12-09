import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fail = vi.hoisted(() => ({ stat: null as string | null, readFile: null as string | null }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const failWith = (code: string): Promise<never> =>
    Promise.reject(Object.assign(new Error(code), { code }))
  return {
    ...actual,
    stat: ((...args: Parameters<typeof actual.stat>) =>
      fail.stat ? failWith(fail.stat) : actual.stat(...args)) as typeof actual.stat,
    readFile: ((...args: Parameters<typeof actual.readFile>) =>
      fail.readFile ? failWith(fail.readFile) : actual.readFile(...args)) as typeof actual.readFile
  }
})

const { checkWorktreeFolder } = await import('./worktree-git-file-link')

describe('checkWorktreeFolder', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'worktree-folder-check-'))
    fail.stat = null
    fail.readFile = null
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
      fail.stat = code
      expect(await checkWorktreeFolder(root)).toEqual({ state: 'unreadable' })
    }
  )

  it.each(['EACCES', 'EPERM', 'EIO'])(
    'is unreadable when its .git file fails with %s',
    async (code) => {
      fail.readFile = code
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
