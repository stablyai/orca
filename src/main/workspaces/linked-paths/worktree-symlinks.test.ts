import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  statSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  existsSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyWorktreeIncludedFiles } from '../../runtime/workspaces/task-folder/task-folder-include-copy'
import {
  createWorktreeCopiedPaths,
  createWorktreeLinkedPaths,
  createWorktreeSharedPaths,
  removeWorktreeLinkedPaths,
  restoreWorktreeLinkedPaths
} from './worktree-symlinks'

const posixIt = process.platform === 'win32' ? it.skip : it

describe('createWorktreeSharedPaths', () => {
  let root: string
  let primary: string
  let worktree: string
  let warn: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-sharedpaths-'))
    primary = join(root, 'primary')
    worktree = join(root, 'worktree')
    mkdirSync(primary, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
    error.mockRestore()
    rmSync(root, { recursive: true, force: true })
  })

  // Shared mode must link even on APFS so one dependency install serves every worktree.

  posixIt('shares one directory so worktree writes reach the primary checkout', async () => {
    mkdirSync(join(primary, 'node_modules'))

    await createWorktreeSharedPaths(primary, worktree, ['node_modules'], { platform: 'linux' })

    writeFileSync(join(worktree, 'node_modules', 'installed'), 'SHARED\n')
    expect(readFileSync(join(primary, 'node_modules', 'installed'), 'utf8')).toBe('SHARED\n')
  })
})

describe('createWorktreeCopiedPaths', () => {
  let root: string
  let primary: string
  let worktree: string
  let warn: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-copiedpaths-'))
    primary = join(root, 'primary')
    worktree = join(root, 'worktree')
    mkdirSync(primary, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
    error.mockRestore()
    rmSync(root, { recursive: true, force: true })
  })

  it('copies a file so worktree edits never leak back to the primary checkout', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')

    await createWorktreeCopiedPaths(primary, worktree, ['.env'], { platform: 'linux' })

    expect(lstatSync(join(worktree, '.env')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('SECRET=1\n')
    writeFileSync(join(worktree, '.env'), 'SECRET=2\n')
    expect(readFileSync(join(primary, '.env'), 'utf8')).toBe('SECRET=1\n')
  })

  posixIt('dereferences a symlinked file entry so edits do not leak to the primary', async () => {
    writeFileSync(join(primary, '.env.shared'), 'SECRET=1\n')
    symlinkSync(join(primary, '.env.shared'), join(primary, '.env'))

    await createWorktreeCopiedPaths(primary, worktree, ['.env'], { platform: 'linux' })

    expect(lstatSync(join(worktree, '.env')).isSymbolicLink()).toBe(false)
    writeFileSync(join(worktree, '.env'), 'SECRET=2\n')
    expect(readFileSync(join(primary, '.env.shared'), 'utf8')).toBe('SECRET=1\n')
  })

  posixIt('points package links in a copied folder at the worktree, not the primary', async () => {
    worktree = join(root, 'workspaces', 'feature')
    for (const checkout of [primary, worktree]) {
      mkdirSync(join(checkout, 'packages', 'ui'), { recursive: true })
      writeFileSync(join(checkout, 'packages', 'ui', 'index.js'), 'original\n')
    }
    mkdirSync(join(root, 'sibling'))
    mkdirSync(join(primary, 'node_modules'))
    symlinkSync('../packages/ui', join(primary, 'node_modules', 'ui'))
    symlinkSync('../../sibling', join(primary, 'node_modules', 'sibling'))

    await createWorktreeCopiedPaths(primary, worktree, ['node_modules'], { platform: 'linux' })

    writeFileSync(join(worktree, 'node_modules', 'ui', 'index.js'), 'edited\n')
    expect(readFileSync(join(worktree, 'packages', 'ui', 'index.js'), 'utf8')).toBe('edited\n')
    expect(readFileSync(join(primary, 'packages', 'ui', 'index.js'), 'utf8')).toBe('original\n')
    // A project outside the repository has no copy in the worktree.
    expect(statSync(join(worktree, 'node_modules', 'sibling')).isDirectory()).toBe(true)
  })
})

describe('removeWorktreeLinkedPaths', () => {
  let root: string
  let primary: string
  let worktree: string
  let error: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-unlink-'))
    primary = join(root, 'primary')
    worktree = join(root, 'worktree')
    mkdirSync(primary, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    error.mockRestore()
    rmSync(root, { recursive: true, force: true })
  })

  it('unlinks a configured directory link while preserving its target and regular files', async () => {
    mkdirSync(join(primary, 'node_modules'))
    symlinkSync(join(primary, 'node_modules'), join(worktree, 'node_modules'), 'junction')
    writeFileSync(join(worktree, 'notes.txt'), 'local notes\n')

    await removeWorktreeLinkedPaths(worktree, ['node_modules', 'notes.txt'])

    expect(existsSync(join(worktree, 'node_modules'))).toBe(false)
    expect(statSync(join(primary, 'node_modules')).isDirectory()).toBe(true)
    expect(readFileSync(join(worktree, 'notes.txt'), 'utf8')).toBe('local notes\n')
  })

  // File symlinks need elevation or Developer Mode on Windows.
  posixIt('unlinks a configured file symlink while preserving its target', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')
    symlinkSync(join(primary, '.env'), join(worktree, '.env'), 'file')

    await removeWorktreeLinkedPaths(worktree, ['.env'])

    expect(existsSync(join(worktree, '.env'))).toBe(false)
    expect(statSync(join(primary, '.env')).isFile()).toBe(true)
  })

  it('restores a link whose parent is itself a restored link', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    mkdirSync(join(primary, 'cache'))
    mkdirSync(join(worktree, 'real'))
    symlinkSync(join(worktree, 'real'), join(worktree, 'config'), linkType)
    symlinkSync(join(primary, 'cache'), join(worktree, 'config', 'cache'), linkType)

    const removed = await removeWorktreeLinkedPaths(worktree, ['config/cache', 'config'])
    expect(readdirSync(worktree)).toEqual(['real'])
    expect(readdirSync(join(worktree, 'real'))).toEqual([])
    await restoreWorktreeLinkedPaths(removed)

    expect(lstatSync(join(worktree, 'config')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(worktree, 'real', 'cache')).isSymbolicLink()).toBe(true)
  })

  it('restores nothing through a parent folder swapped for a link to the outside', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    const outside = join(root, 'outside')
    mkdirSync(outside)
    mkdirSync(join(primary, 'shared'))
    mkdirSync(join(worktree, 'packages', 'app'), { recursive: true })
    const links = ['shared', 'packages/app/shared']
    for (const link of links) {
      symlinkSync(join(primary, 'shared'), join(worktree, link), linkType)
    }

    const removed = await removeWorktreeLinkedPaths(worktree, links)
    renameSync(join(worktree, 'packages'), join(root, 'packages-before'))
    symlinkSync(outside, join(worktree, 'packages'), linkType)
    await restoreWorktreeLinkedPaths(removed)

    expect(readdirSync(outside)).toEqual([])
    expect(lstatSync(join(worktree, 'shared')).isSymbolicLink()).toBe(true)
  })

  it('restores nothing when the worktree folder was moved and replaced by a link', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    const moved = join(root, 'moved')
    mkdirSync(join(primary, 'shared'))
    mkdirSync(join(worktree, 'packages'))
    const links = ['shared', 'packages/shared']
    for (const link of links) {
      symlinkSync(join(primary, 'shared'), join(worktree, link), linkType)
    }

    const removed = await removeWorktreeLinkedPaths(worktree, links)
    expect(removed).toHaveLength(2)
    renameSync(worktree, moved)
    symlinkSync(moved, worktree, linkType)
    await restoreWorktreeLinkedPaths(removed)

    expect(readdirSync(moved)).toEqual(['packages'])
    expect(readdirSync(join(moved, 'packages'))).toEqual([])
  })

  it('rejects unsafe paths without touching the filesystem', async () => {
    writeFileSync(join(root, 'outside-file'), 'DO_NOT_DELETE')
    await removeWorktreeLinkedPaths(worktree, ['../outside-file'])
    expect(existsSync(join(root, 'outside-file'))).toBe(true)
  })

  it('blocks writes, mkdir, and unlinks through symlinked parent folders pointing outside the worktree', async () => {
    const outside = join(root, 'outside')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    mkdirSync(join(primary, 'config', 'deep'), { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(primary, 'config', '.env'), 'SECRET=1\n')
    writeFileSync(join(primary, 'config', 'deep', '.env'), 'SECRET=2\n')
    symlinkSync(outside, join(worktree, 'config'), linkType)

    await createWorktreeCopiedPaths(primary, worktree, ['config/.env', 'config/deep/.env'])
    await createWorktreeLinkedPaths(primary, worktree, ['config/.env', 'config/deep/.env'])
    await createWorktreeSharedPaths(primary, worktree, ['config/deep'])
    expect(
      await copyWorktreeIncludedFiles(primary, worktree, ['config/.env', 'config/deep/.env'])
    ).toEqual([])
    expect(readdirSync(outside)).toEqual([])

    symlinkSync(primary, join(outside, 'keep-link'), linkType)
    await removeWorktreeLinkedPaths(worktree, ['config/keep-link'])
    expect(readdirSync(outside)).toEqual(['keep-link'])
  })

  it('allows symlinked parent folders that stay inside the worktree and skips dangling parents', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    mkdirSync(join(primary, 'config', 'deep'), { recursive: true })
    mkdirSync(join(worktree, 'real'), { recursive: true })
    writeFileSync(join(primary, 'config', '.env'), 'INSIDE=1\n')
    writeFileSync(join(primary, 'config', 'deep', '.env'), 'INSIDE=2\n')
    symlinkSync(join(worktree, 'real'), join(worktree, 'config'), linkType)

    await createWorktreeCopiedPaths(primary, worktree, ['config/.env'])
    expect(readFileSync(join(worktree, 'real', '.env'), 'utf8')).toBe('INSIDE=1\n')
    expect(await copyWorktreeIncludedFiles(primary, worktree, ['config/deep/.env'])).toEqual([
      'config/deep/.env'
    ])
    expect(readFileSync(join(worktree, 'real', 'deep', '.env'), 'utf8')).toBe('INSIDE=2\n')

    symlinkSync(join(root, 'does-not-exist'), join(worktree, 'dangling'), linkType)
    mkdirSync(join(primary, 'dangling'), { recursive: true })
    writeFileSync(join(primary, 'dangling', '.env'), 'SKIP=1\n')
    expect(await copyWorktreeIncludedFiles(primary, worktree, ['dangling/.env'])).toEqual([])
  })
})
