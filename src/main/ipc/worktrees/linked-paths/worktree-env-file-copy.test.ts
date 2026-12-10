import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyWorktreeEnvFiles, projectCopiesEnvFiles } from './worktree-env-file-copy'

describe('copyWorktreeEnvFiles', () => {
  let root: string
  let primary: string
  let worktree: string
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-envcopy-'))
    primary = join(root, 'primary')
    worktree = join(root, 'worktree')
    mkdirSync(primary, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
    rmSync(root, { recursive: true, force: true })
  })

  it('copies .env* files at every depth and skips generated trees', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')
    mkdirSync(join(primary, 'apps/web'), { recursive: true })
    writeFileSync(join(primary, 'apps/web/.env.local'), 'LOCAL=1\n')
    writeFileSync(join(primary, 'package.json'), '{}\n')
    mkdirSync(join(primary, 'node_modules/pkg'), { recursive: true })
    writeFileSync(join(primary, 'node_modules/pkg/.env'), 'DEP=1\n')
    mkdirSync(join(primary, '.git'))
    writeFileSync(join(primary, '.git/.env'), 'GIT=1\n')
    mkdirSync(join(primary, '.env.d'))

    const warning = await copyWorktreeEnvFiles(primary, worktree)

    expect(warning).toBeUndefined()
    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('SECRET=1\n')
    expect(readFileSync(join(worktree, 'apps/web/.env.local'), 'utf8')).toBe('LOCAL=1\n')
    expect(existsSync(join(worktree, 'package.json'))).toBe(false)
    expect(existsSync(join(worktree, 'node_modules/pkg/.env'))).toBe(false)
    expect(existsSync(join(worktree, '.git/.env'))).toBe(false)
    expect(existsSync(join(worktree, '.env.d'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'never follows symlinked env files or folders',
    async () => {
      writeFileSync(join(primary, 'target.txt'), 'TARGET=1\n')
      symlinkSync(join(primary, 'target.txt'), join(primary, '.env-link'))
      mkdirSync(join(primary, 'realdir'))
      writeFileSync(join(primary, 'realdir/.env'), 'REAL=1\n')
      symlinkSync(join(primary, 'realdir'), join(primary, 'linkdir'))

      const warning = await copyWorktreeEnvFiles(primary, worktree)

      expect(warning).toBeUndefined()
      expect(existsSync(join(worktree, '.env-link'))).toBe(false)
      expect(existsSync(join(worktree, 'linkdir'))).toBe(false)
      expect(readFileSync(join(worktree, 'realdir/.env'), 'utf8')).toBe('REAL=1\n')
    }
  )

  it('keeps a nested file the worktree already carries and stays silent', async () => {
    mkdirSync(join(primary, 'apps/web'), { recursive: true })
    writeFileSync(join(primary, 'apps/web/.env.local'), 'PRIMARY\n')
    mkdirSync(join(worktree, 'apps/web'), { recursive: true })
    writeFileSync(join(worktree, 'apps/web/.env.local'), 'WORKTREE\n')

    const warning = await copyWorktreeEnvFiles(primary, worktree)

    expect(warning).toBeUndefined()
    expect(readFileSync(join(worktree, 'apps/web/.env.local'), 'utf8')).toBe('WORKTREE\n')
  })

  it('degrades one failed nested file to a warning while still copying the rest', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')
    mkdirSync(join(primary, 'apps/web'), { recursive: true })
    writeFileSync(join(primary, 'apps/web/.env.local'), 'LOCAL=1\n')
    mkdirSync(join(worktree, 'apps/web/.env.local'), { recursive: true })

    const warning = await copyWorktreeEnvFiles(primary, worktree)

    expect(warning).toContain('apps/web/.env.local')
    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it.skipIf(process.platform === 'win32')(
    'refuses to write through a symlinked folder in the worktree',
    async () => {
      mkdirSync(join(primary, 'apps'), { recursive: true })
      writeFileSync(join(primary, 'apps/.env'), 'SECRET=1\n')
      const outside = join(root, 'outside')
      mkdirSync(outside)
      symlinkSync(outside, join(worktree, 'apps'))

      const warning = await copyWorktreeEnvFiles(primary, worktree)

      expect(warning).toContain('apps/.env')
      expect(existsSync(join(outside, '.env'))).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'warns when a folder cannot be searched and still copies the rest',
    async () => {
      writeFileSync(join(primary, '.env'), 'SECRET=1\n')
      mkdirSync(join(primary, 'locked'))
      writeFileSync(join(primary, 'locked/.env'), 'LOCKED=1\n')
      chmodSync(join(primary, 'locked'), 0o000)

      try {
        const warning = await copyWorktreeEnvFiles(primary, worktree)

        expect(warning).toContain('"locked"')
        expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('SECRET=1\n')
      } finally {
        chmodSync(join(primary, 'locked'), 0o755)
      }
    }
  )

  it('does not copy from a worktree nested inside the primary back into itself', async () => {
    writeFileSync(join(primary, '.env'), 'SECRET=1\n')
    const nested = join(primary, 'nested-wt')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, '.env.local'), 'NESTED=1\n')

    const warning = await copyWorktreeEnvFiles(primary, nested)

    expect(warning).toBeUndefined()
    expect(readFileSync(join(nested, '.env'), 'utf8')).toBe('SECRET=1\n')
    expect(readFileSync(join(nested, '.env.local'), 'utf8')).toBe('NESTED=1\n')
    expect(existsSync(join(nested, 'nested-wt'))).toBe(false)
  })
})

describe('projectCopiesEnvFiles', () => {
  it('is true only for a project that owns the repo and opted in', () => {
    const store = {
      getProjects: () => [
        { sourceRepoIds: ['repo-other'], config: { copyEnvFiles: true } },
        { sourceRepoIds: ['repo-own'], config: { copyEnvFiles: true } }
      ]
    }
    expect(projectCopiesEnvFiles(store, 'repo-own')).toBe(true)
    expect(projectCopiesEnvFiles(store, 'repo-none')).toBe(false)
    expect(projectCopiesEnvFiles(undefined, 'repo-own')).toBe(false)
  })
})
