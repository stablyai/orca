import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsyncMock } = vi.hoisted(() => ({ gitExecFileAsyncMock: vi.fn() }))

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

import {
  clearVerifiedGitDirCache,
  verifyWorktreeGitDirOwnership
} from './git-cat-file-batch-ownership'

// Windows resolves system config from a real git.exe on PATH, which this fixture does not provide.
describe.skipIf(process.platform === 'win32')('verifyWorktreeGitDirOwnership invalidation', () => {
  let root: string
  let worktreePath: string
  let located: { gitDir: string; commonDir: string }
  let globalConfigPath: string
  let pathDirs: string[]

  function gitAcceptsOwnership(): void {
    gitExecFileAsyncMock.mockImplementation(async () => ({
      stdout: `${located.gitDir}\n${located.commonDir}\n`,
      stderr: ''
    }))
  }

  // Only a read that runs Git again can see this refusal; a cache hit still answers true.
  function gitRefusesOwnership(): void {
    gitExecFileAsyncMock.mockImplementation(async () => {
      throw new Error('fatal: detected dubious ownership')
    })
  }

  async function verify(): Promise<boolean> {
    return verifyWorktreeGitDirOwnership(worktreePath, located, {})
  }

  beforeEach(() => {
    // Frozen before the fixture is written, so cached reads cannot lose their hit by crossing the racy-write window.
    vi.useFakeTimers({ toFake: ['Date'] })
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
    // A fresh temp root per test keeps the PATH-keyed git lookup from matching an earlier test's entry.
    vi.stubEnv('PATH', pathDirs.join(':'))

    gitExecFileAsyncMock.mockReset()
    gitAcceptsOwnership()
    clearVerifiedGitDirCache()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    clearVerifiedGitDirCache()
    rmSync(root, { recursive: true, force: true })
  })

  it('verifies with Git again when protected config changes inside the cache TTL', async () => {
    expect(await verify()).toBe(true)
    gitRefusesOwnership()
    expect(await verify()).toBe(true)

    writeFileSync(globalConfigPath, '[safe]\n\tdirectory = /somewhere/else\n')

    expect(await verify()).toBe(false)
  })

  it('verifies with Git on every read while the policy cannot be signed', async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', 'relative.gitconfig')

    expect(await verify()).toBe(true)
    gitRefusesOwnership()

    expect(await verify()).toBe(false)
  })

  it('verifies with Git again when the git binary on PATH is replaced or PATH changes', async () => {
    expect(await verify()).toBe(true)
    gitRefusesOwnership()
    expect(await verify()).toBe(true)

    // Removing the remembered binary forces a rescan that lands on a different prefix.
    rmSync(join(pathDirs[2], 'git'))
    const otherBin = join(root, 'other-prefix', 'bin')
    mkdirSync(otherBin, { recursive: true })
    writeFileSync(join(otherBin, 'git'), '')
    vi.stubEnv('PATH', [...pathDirs, otherBin].join(':'))
    expect(await verify()).toBe(false)

    gitAcceptsOwnership()
    expect(await verify()).toBe(true)
    gitRefusesOwnership()

    // The remembered binary still exists, so only the PATH change can move the lookup back to the first prefix.
    writeFileSync(join(pathDirs[2], 'git'), '')
    vi.stubEnv('PATH', [pathDirs[2], otherBin].join(':'))
    expect(await verify()).toBe(false)
  })
})
