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

import {
  clearVerifiedGitDirCache,
  verifyWorktreeGitDirOwnership
} from './git-cat-file-batch-ownership'

// Perf contract for #59796: a warm blob read re-signed protected Git config by rediscovering the Git dir the batch
// pool had just located and walking PATH in series for git. Reverting the fix makes the warm read stat inside the
// worktree again and probe the two PATH misses before the real binary.
// Windows resolves system config from a real git.exe on PATH, which this fixture does not provide.
describe.skipIf(process.platform === 'win32')('verifyWorktreeGitDirOwnership warm path', () => {
  let root: string
  let worktreePath: string
  let located: { gitDir: string; commonDir: string }
  let globalConfigPath: string
  let pathDirs: string[]

  beforeEach(() => {
    // Frozen before the fixture is written, so every read signs the config as a recent write and the warm read cannot
    // miss the cache by crossing the racy-write window on a slow runner. Real timers keep the verify deadlines working.
    vi.useFakeTimers({ toFake: ['Date'] })
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-ownership-perf-')))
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
    // A fresh temp root per run keeps the PATH-keyed git lookup from matching an earlier entry.
    vi.stubEnv('PATH', pathDirs.join(':'))

    gitExecFileAsyncMock.mockReset()
    gitExecFileAsyncMock.mockImplementation(async () => ({
      stdout: `${located.gitDir}\n${located.commonDir}\n`,
      stderr: ''
    }))
    clearVerifiedGitDirCache()
    probed.access.length = 0
    probed.stat.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    clearVerifiedGitDirCache()
    rmSync(root, { recursive: true, force: true })
  })

  it('answers a warm read without rediscovering the Git dir or rescanning PATH', async () => {
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)
    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)

    probed.access.length = 0
    probed.stat.length = 0
    expect(await verifyWorktreeGitDirOwnership(worktreePath, located, {})).toBe(true)

    expect(gitExecFileAsyncMock).toHaveBeenCalledTimes(1)
    // No discovery walk: nothing inside the worktree is statted again.
    expect(probed.stat.filter((target) => target.startsWith(worktreePath))).toEqual([])
    // The protected config is still signed on the warm read.
    expect(probed.stat).toContain(globalConfigPath)
    expect(probed.access).toEqual([join(pathDirs[2], 'git')])
  })
})
