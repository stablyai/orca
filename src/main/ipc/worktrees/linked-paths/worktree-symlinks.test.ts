import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  statSync,
  lstatSync,
  readFileSync,
  rmSync,
  renameSync,
  symlinkSync,
  existsSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getRemovalLinkPaths,
  getWorktreeSharedLinkPathsAsync
} from '../../../git/worktrees/content-paths/worktree-shared-directories'
import {
  createWorktreeCopiedPaths,
  createWorktreeSharedPaths,
  removeWorktreeLinkedPaths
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

    await removeWorktreeLinkedPaths(worktree, ['node_modules', 'notes.txt'], {
      primaryPath: primary
    })

    expect(existsSync(join(worktree, 'node_modules'))).toBe(false)
    expect(statSync(join(primary, 'node_modules')).isDirectory()).toBe(true)
    expect(readFileSync(join(worktree, 'notes.txt'), 'utf8')).toBe('local notes\n')
  })

  // File symlinks need elevation or Developer Mode on Windows.
  posixIt('unlinks a configured file symlink while preserving its target', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')
    symlinkSync(join(primary, '.env'), join(worktree, '.env'), 'file')

    await removeWorktreeLinkedPaths(worktree, ['.env'], { primaryPath: primary })

    expect(existsSync(join(worktree, '.env'))).toBe(false)
    expect(statSync(join(primary, '.env')).isFile()).toBe(true)
  })

  it('preserves a visible user link when a sibling starts sharing the same directory', async () => {
    const repo = { path: primary }
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    mkdirSync(join(primary, 'cache'))
    symlinkSync(join(primary, 'cache'), join(worktree, 'cache'), 'junction')
    await getWorktreeSharedLinkPathsAsync(repo)

    writeFileSync(join(primary, 'orca.yaml'), 'worktree:\n  sharedDirectories: [cache]\n')
    const shared = await getWorktreeSharedLinkPathsAsync(repo, 'stage')
    await createWorktreeSharedPaths(primary, sibling, shared)
    for (const path of [worktree, sibling]) {
      const { linkedPaths, createdLinkIds } = await getRemovalLinkPaths(repo, path)
      await removeWorktreeLinkedPaths(path, linkedPaths, {
        primaryPath: primary,
        createdLinkIds
      })
    }

    expect(lstatSync(join(worktree, 'cache')).isSymbolicLink()).toBe(true)
    expect(existsSync(join(sibling, 'cache'))).toBe(false)

    await createWorktreeSharedPaths(primary, sibling, shared)
    const plan = await getRemovalLinkPaths(repo, sibling)
    expect(plan.linkedPaths).toEqual(['cache'])
    rmSync(sibling, { recursive: true })
    renameSync(worktree, sibling)
    await removeWorktreeLinkedPaths(sibling, plan.linkedPaths, {
      primaryPath: primary,
      createdLinkIds: plan.createdLinkIds
    })
    expect(lstatSync(join(sibling, 'cache')).isSymbolicLink()).toBe(true)
    expect((await getRemovalLinkPaths(repo, sibling)).linkedPaths).toEqual([])
  })

  it('keeps unrelated links and never unlinks through a redirected parent', async () => {
    const external = join(root, 'elsewhere')
    mkdirSync(external)
    mkdirSync(join(primary, 'nested', 'cache'), { recursive: true })
    symlinkSync(external, join(worktree, 'cache'), 'junction')
    symlinkSync(external, join(worktree, 'nested'), 'junction')
    symlinkSync(join(primary, 'nested', 'cache'), join(external, 'cache'), 'junction')

    await removeWorktreeLinkedPaths(worktree, ['cache', 'nested/cache', '../elsewhere/cache'], {
      primaryPath: primary
    })

    expect(lstatSync(join(worktree, 'cache')).isSymbolicLink()).toBe(true)
    expect(lstatSync(join(external, 'cache')).isSymbolicLink()).toBe(true)
  })
})
