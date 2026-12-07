import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsyncMock, probed } = vi.hoisted(() => {
  const probed: { access: string[]; stat: string[] } = { access: [], stat: [] }
  return { gitExecFileAsyncMock: vi.fn(), probed }
})

// Call-through wrappers: the real filesystem answers, the test only records which paths were probed.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    access: async (...args: Parameters<typeof actual.access>) => {
      probed.access.push(String(args[0]))
      return actual.access(...args)
    },
    stat: async (...args: Parameters<typeof actual.stat>) => {
      probed.stat.push(String(args[0]))
      return actual.stat(...args)
    }
  }
})

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

import { clearPosixGitPathLookupCache } from '../../../github/repositories/local-git-config-signature-files'
import {
  clearVerifiedGitDirCache,
  verifyWorktreeGitDirOwnership
} from './git-cat-file-batch-ownership'

function forgetProbedPaths(): void {
  probed.access.length = 0
  probed.stat.length = 0
}

// Windows resolves system config from a real git.exe on PATH, which this fixture does not provide.
describe.skipIf(process.platform === 'win32')('verifyWorktreeGitDirOwnership warm path', () => {
  let root: string
  let worktreePath: string
  let located: { gitDir: string; commonDir: string }
  let globalConfigPath: string
  let pathDirs: string[]

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-ownership-')))
    worktreePath = join(root, 'repo')
    const gitDir = join(worktreePath, '.git')
    mkdirSync(join(gitDir, 'objects'), { recursive: true })
    mkdirSync(join(gitDir, 'refs'), { recursive: true })
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n')
    located = { gitDir, commonDir: gitDir }

    const home = join(root, 'home')
    mkdirSync(home)
    globalConfigPath = join(home, '.gitconfig')
    writeFileSync(globalConfigPath, '[user]\n\tname = before\n')

    // The real binary sits third so an unremembered lookup has to probe two misses first.
    pathDirs = ['bin-a', 'bin-b', 'prefix/bin'].map((name) => join(root, name))
    for (const dir of pathDirs) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(pathDirs[2], 'git'), '')

    for (const name of [
      'GIT_DIR',
      'GIT_COMMON_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_CEILING_DIRECTORIES',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_REPLACE_REF_BASE',
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_PARAMETERS',
      'GIT_CONFIG_GLOBAL',
      'GIT_CONFIG_SYSTEM',
      'GIT_CONFIG_NOSYSTEM',
      'GIT_TEST_ASSUME_DIFFERENT_OWNER'
    ]) {
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
    vi.stubEnv('PATH', pathDirs.join(':'))

    gitExecFileAsyncMock.mockReset()
    gitExecFileAsyncMock.mockImplementation(async () => ({
      stdout: `${located.gitDir}\n${located.commonDir}\n`,
      stderr: ''
    }))
    clearVerifiedGitDirCache()
    clearPosixGitPathLookupCache()
    forgetProbedPaths()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    clearVerifiedGitDirCache()
    clearPosixGitPathLookupCache()
    rmSync(root, { recursive: true, force: true })
  })

  it('answers a warm read without rediscovering the Git dir or rescanning PATH', async () => {
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)

    forgetProbedPaths()
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)

    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)
    // No discovery walk: nothing inside the worktree is statted again.
    expect(probed.stat.filter((target) => target.startsWith(worktreePath))).toEqual([])
    // The protected config is still signed on the warm read.
    expect(probed.stat).toContain(globalConfigPath)
    if (process.platform !== 'win32') {
      expect(probed.access).toEqual([join(pathDirs[2], 'git')])
    }
  })

  it('verifies with Git again when protected config changes inside the cache TTL', async () => {
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)

    writeFileSync(globalConfigPath, '[safe]\n\tdirectory = /somewhere/else\n')
    gitExecFileAsyncMock.mockImplementation(async () => {
      throw new Error('fatal: detected dubious ownership')
    })

    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(false)
    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('verifies with Git on every read while the policy cannot be signed', async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', 'relative.gitconfig')

    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)

    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform === 'win32')(
    'verifies with Git again when the git binary on PATH is replaced or PATH changes',
    async () => {
      expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
      expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)

      // Removing the remembered binary forces a rescan that lands on a different prefix.
      rmSync(join(pathDirs[2], 'git'))
      const otherBin = join(root, 'other-prefix', 'bin')
      mkdirSync(otherBin, { recursive: true })
      writeFileSync(join(otherBin, 'git'), '')
      vi.stubEnv('PATH', [...pathDirs, otherBin].join(':'))
      expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
      expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(2)

      writeFileSync(join(pathDirs[2], 'git'), '')
      vi.stubEnv('PATH', [pathDirs[2], otherBin].join(':'))
      expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
      expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(3)
    }
  )
})
