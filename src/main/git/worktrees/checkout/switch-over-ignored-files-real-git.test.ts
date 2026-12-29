import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as routing from '../../command-runner/host-routing/wsl-drive-checkout-git-routing'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { getStatus } from '../../source-control/status/status-read'
import { BranchSwitchRefusedError, switchBranchGuarded } from './branch-switch'
import { checkoutBranch } from './checkout'
import { parseCheckoutOverwriteRefusal } from './checkout-skipped-paths'

installRealWorkerThreadChildProcesses()

let repo = ''

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

function switchToFeat(duringAgentCheck = () => {}) {
  return switchBranchGuarded(
    repo,
    'feat',
    {},
    {
      getStatus: () => getStatus(repo, { includeLineStats: false }),
      checkout: (branch, creation, guards) => checkoutBranch(repo, branch, guards, creation),
      getAgentBlocker: async () => {
        duringAgentCheck()
        return null
      }
    }
  )
}

// `main` ignores *.env and cache/; `feat` tracks local.env and a file named cache.
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-switch-ignored-'))
  git('init', '-q')
  git('symbolic-ref', 'HEAD', 'refs/heads/main')
  git('config', 'user.email', 'dev@example.invalid')
  git('config', 'user.name', 'Dev')
  git('config', 'core.autocrlf', 'false')
  git('config', 'core.hooksPath', join(repo, '.git', 'no-hooks'))
  writeFileSync(join(repo, '.gitignore'), '*.env\ncache/\n')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  git('checkout', '-q', '-b', 'feat')
  writeFileSync(join(repo, 'local.env'), 'SHARED=1\n')
  writeFileSync(join(repo, 'cache'), 'a file\n')
  git('add', '-f', 'local.env', 'cache')
  git('commit', '-q', '-m', 'track ignored paths')
  git('checkout', '-q', 'main')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(repo, { recursive: true, force: true })
})

it('carries the index, working edits and untracked files across an unrelated switch', async () => {
  writeFileSync(join(repo, '.gitignore'), 'staged\n')
  git('add', '.gitignore')
  writeFileSync(join(repo, '.gitignore'), 'working\n')
  writeFileSync(join(repo, 'notes'), 'draft\n')

  await switchToFeat()
  expect(git('branch', '--show-current')).toBe('feat')
  expect(git('show', ':.gitignore')).toBe('staged')
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('working\n')
  expect(readFileSync(join(repo, 'notes'), 'utf8')).toBe('draft\n')
})

it('names a tracked edit Git refuses to replace and keeps it on the original branch', async () => {
  writeFileSync(join(repo, '.gitignore'), 'main\n')
  git('commit', '-qam', 'different ignore list')
  writeFileSync(join(repo, '.gitignore'), 'working\n')

  await expect(switchToFeat()).rejects.toThrow(
    'Your local changes to the following files would be overwritten by checkout: .gitignore'
  )
  expect(git('branch', '--show-current')).toBe('main')
  expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('working\n')
})

it('blocks dirty edits after delayed write sampling chooses minimal stat', async () => {
  writeFileSync(join(repo, 'notes'), 'mine')
  let minimal = false
  vi.spyOn(routing, 'pendingWslDriveCheckoutGitRouting').mockImplementation(async (args) => {
    if (args.includes('checkout')) {
      await Promise.resolve()
      minimal = true
    }
  })
  vi.spyOn(routing, 'runsMinimalStat').mockImplementation(() => minimal)
  await expect(switchToFeat()).rejects.toThrow(BranchSwitchRefusedError)
  expect(git('branch', '--show-current')).toBe('main')
  expect(readFileSync(join(repo, 'notes'), 'utf8')).toBe('mine')
})

// Git for Windows can lack both the inode and change time needed to detect this replacement.
it.skipIf(process.platform === 'win32').each(['clean', 'dirty'] as const)(
  'keeps a same-size local edit hidden by minimal stat checks on a %s switch',
  async (status) => {
    const file = join(repo, 'config.txt')
    const past = new Date('2020-01-01T00:00:00Z')
    writeFileSync(file, 'base\n')
    utimesSync(file, past, past)
    git('add', 'config.txt')
    git('commit', '-qm', 'add config on main')
    const replacement = join(repo, 'config.txt.next')
    writeFileSync(replacement, 'mine\n')
    utimesSync(replacement, past, past)
    renameSync(replacement, file)
    git('config', 'core.checkStat', 'minimal')
    git('config', 'core.trustctime', 'false')

    let minimal = false
    if (status === 'dirty') {
      // An unrelated edit admits a dirty switch. Simulate the WSL sample changing afterwards.
      writeFileSync(join(repo, 'notes'), 'draft')
      vi.spyOn(routing, 'runsMinimalStat').mockImplementation(() => minimal)
    }
    await expect(
      switchToFeat(() => {
        minimal = true
      })
    ).rejects.toThrow(BranchSwitchRefusedError)
    expect(git('branch', '--show-current')).toBe('main')
    expect(readFileSync(file, 'utf8')).toBe('mine\n')
  }
)

describe('switching to a branch that tracks a path ignored here', () => {
  it.each([
    {
      ignored: 'local.env',
      refusal:
        'The following untracked working tree files would be overwritten by checkout: local.env'
    },
    {
      ignored: 'cache/entry',
      refusal: 'Updating the following directories would lose untracked files in them: cache'
    }
  ])('refuses with the path Git names and keeps $ignored', async ({ ignored, refusal }) => {
    mkdirSync(join(repo, 'cache'), { recursive: true })
    writeFileSync(join(repo, ignored), 'MINE=1\n')

    await expect(switchToFeat()).rejects.toThrow(new BranchSwitchRefusedError(refusal))
    expect(git('branch', '--show-current')).toBe('main')
    expect(readFileSync(join(repo, ignored), 'utf8')).toBe('MINE=1\n')
  })

  it('switches when no ignored file is in the way, and leaves the others alone', async () => {
    writeFileSync(join(repo, 'other.env'), 'MINE=1\n')
    expect((await switchToFeat()).branch).toBe('feat')
    expect(readFileSync(join(repo, 'other.env'), 'utf8')).toBe('MINE=1\n')
  })
})

it('keeps an untracked file in an ignored submodule that a recursing switch would overwrite', async () => {
  const lib = join(repo, 'lib')
  const identity = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid']
  git('init', '-q', 'lib')
  git('-C', 'lib', ...identity, 'commit', '-q', '--allow-empty', '-m', 'base')
  git('submodule', 'add', './lib', 'lib')
  git('submodule', 'absorbgitdirs')
  git('config', '-f', '.gitmodules', 'submodule.lib.ignore', 'dirty')
  git('add', '.gitmodules')
  git('commit', '-q', '-m', 'add lib')
  git('checkout', '-q', '-B', 'feat')
  writeFileSync(join(lib, 'new'), 'theirs\n')
  git('-C', 'lib', 'add', 'new')
  git('-C', 'lib', ...identity, 'commit', '-q', '-m', 'track new')
  git('commit', '-q', '-a', '-m', 'bump lib')
  git('config', 'submodule.recurse', 'true')
  git('checkout', '-q', 'main')
  writeFileSync(join(lib, 'new'), 'mine\n')

  await expect(switchToFeat()).rejects.toThrow(BranchSwitchRefusedError)
  expect(readFileSync(join(lib, 'new'), 'utf8')).toBe('mine\n')
})

it('keeps an untracked file in an ignored submodule that the target replaces with a file', async () => {
  const identity = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid']
  for (const name of ['kept', 'replaced']) {
    git('init', '-q', name)
    git('-C', name, ...identity, 'commit', '-q', '--allow-empty', '-m', 'base')
    git('submodule', 'add', `./${name}`, name)
    git('config', '-f', '.gitmodules', `submodule.${name}.ignore`, 'dirty')
  }
  git('submodule', 'absorbgitdirs')
  git('add', '.gitmodules')
  git('commit', '-q', '-m', 'add submodules')
  git('checkout', '-q', '-B', 'feat')
  git('rm', '-q', 'replaced')
  writeFileSync(join(repo, 'replaced'), 'a file\n')
  git('add', 'replaced')
  git('commit', '-q', '-m', 'replace submodule with a file')
  git('checkout', '-q', 'main')
  git('submodule', 'update', '-q', '--init')
  writeFileSync(join(repo, 'kept', 'new'), 'mine\n')
  writeFileSync(join(repo, 'replaced', 'new'), 'mine\n')

  await expect(switchToFeat()).rejects.toThrow(
    'Commit, stash or clean the changes inside submodule replaced before switching branches.'
  )
  expect(readFileSync(join(repo, 'replaced', 'new'), 'utf8')).toBe('mine\n')

  // A fetch can move the target after the first checks passed.
  const replacing = git('rev-parse', 'feat')
  git('branch', '-f', 'feat', 'main')
  await expect(switchToFeat(() => git('branch', '-f', 'feat', replacing))).rejects.toThrow(
    BranchSwitchRefusedError
  )
  expect(readFileSync(join(repo, 'replaced', 'new'), 'utf8')).toBe('mine\n')
})

it.each([
  [
    'error: The following untracked working tree files would be removed by checkout:\r\n\ta.env\r\n\tb c.env\r\nPlease move or remove them before you switch branches.\r\nAborting\r\n',
    'The following untracked working tree files would be removed by checkout: a.env, b c.env'
  ],
  [
    'error: Your local changes to the following files would be overwritten by checkout:\n\tapp.ts\nPlease commit your changes or stash them before you switch branches.\nAborting\n',
    'Your local changes to the following files would be overwritten by checkout: app.ts'
  ]
])('reads the refusal in %j', (stderr, refusal) => {
  expect(parseCheckoutOverwriteRefusal(stderr)).toBe(refusal)
})
