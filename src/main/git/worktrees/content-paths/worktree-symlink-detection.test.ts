import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findExistingWorktreeSymlinkPaths, getSafeRelativePath } from './worktree-symlink-detection'

describe('getSafeRelativePath', () => {
  it('rejects Windows drive-qualified entries, including drive-relative, on any host', () => {
    expect(getSafeRelativePath('C:\\Windows\\Temp')).toEqual({ safe: false })
    expect(getSafeRelativePath('C:/Windows/Temp')).toEqual({ safe: false })
    expect(getSafeRelativePath('  d:\\payload  ')).toEqual({ safe: false })
    // A drive-relative path can escape the worktree through that drive's current directory.
    expect(getSafeRelativePath('C:payload')).toEqual({ safe: false })
    expect(getSafeRelativePath('c:')).toEqual({ safe: false })
  })

  it('still rejects empty, whitespace-only, and parent-directory entries', () => {
    expect(getSafeRelativePath('')).toEqual({ safe: false })
    expect(getSafeRelativePath('   ')).toEqual({ safe: false })
    expect(getSafeRelativePath('../secrets')).toEqual({ safe: false })
    expect(getSafeRelativePath('safe/../../escape')).toEqual({ safe: false })
    expect(getSafeRelativePath('..\\escape')).toEqual({ safe: false })
    expect(getSafeRelativePath('foo\\..\\..\\escape')).toEqual({ safe: false })
    expect(getSafeRelativePath('.')).toEqual({ safe: false })
    expect(getSafeRelativePath('./')).toEqual({ safe: false })
  })

  it('rejects a drive designator hidden behind a dot segment', () => {
    expect(getSafeRelativePath('./C:payload')).toEqual({ safe: false })
    expect(getSafeRelativePath('.\\C:payload')).toEqual({ safe: false })
  })

  it('rejects unsafe paths after trimming preserved edge spaces', () => {
    expect(getSafeRelativePath('  ./C:payload  ', { preserveEdgeSpaces: true })).toEqual({
      safe: false
    })
    expect(getSafeRelativePath('  /C:payload  ', { preserveEdgeSpaces: true })).toEqual({
      safe: false
    })
    expect(getSafeRelativePath('  ..  ', { preserveEdgeSpaces: true })).toEqual({ safe: false })
  })

  it('preserves edge spaces only when requested', () => {
    expect(getSafeRelativePath(' local.env ')).toEqual({ safe: true, rel: 'local.env' })
    expect(getSafeRelativePath(' local.env ', { preserveEdgeSpaces: true })).toEqual({
      safe: true,
      rel: ' local.env '
    })
  })
})

describe('findExistingWorktreeSymlinkPaths', () => {
  let root: string
  let primary: string
  let worktree: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-symlink-detection-'))
    primary = join(root, 'primary')
    worktree = join(root, 'worktree')
    mkdirSync(primary)
    mkdirSync(worktree)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('only approves a configured shared directory for removal when its link points back to the project', async () => {
    mkdirSync(join(primary, 'cache'))
    mkdirSync(join(primary, 'other'))
    const kind = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(join(primary, 'cache'), join(worktree, 'cache'), kind)
    symlinkSync(join(primary, 'cache'), join(worktree, 'other'), kind)

    const options = { removalRepo: { path: primary } }
    await expect(findExistingWorktreeSymlinkPaths(worktree, ['cache'], options)).resolves.toEqual([
      'cache'
    ])
    await expect(findExistingWorktreeSymlinkPaths(worktree, ['other'], options)).rejects.toThrow()
  })

  // The fixture needs a literal C: directory, which Windows forbids; pure path cases run everywhere.
  const posixIt = process.platform === 'win32' ? it.skip : it

  posixIt('does not report a drive-qualified entry even when the literal path exists', async () => {
    mkdirSync(join(worktree, 'C:'))
    writeFileSync(join(primary, 'payload'), 'X=1\n')
    symlinkSync(join(primary, 'payload'), join(worktree, 'C:', 'payload'))
    symlinkSync(join(primary, 'payload'), join(worktree, 'C:payload'))

    await expect(
      findExistingWorktreeSymlinkPaths(worktree, ['C:/payload', 'C:\\payload', 'C:payload'])
    ).resolves.toEqual([])
  })
})
