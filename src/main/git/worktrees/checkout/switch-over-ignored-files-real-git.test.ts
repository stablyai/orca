import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
      checkout: (branch, creation, leaveSubmodules) =>
        checkoutBranch(repo, branch, { leaveSubmodules }, creation),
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
  rmSync(repo, { recursive: true, force: true })
})

// Git for Windows can lack both the inode and change time needed to detect this replacement.
it.skipIf(process.platform === 'win32')(
  'keeps a same-size local edit hidden by minimal stat checks when switching branches',
  async () => {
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

    await expect(switchToFeat()).rejects.toThrow()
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
  { change: 'replaces the submodule', file: 'deps/lib', ignored: 'local.env', refused: true },
  { change: 'replaces its parent folder', file: 'deps', ignored: 'local.env', refused: true },
  { change: 'replaces its parent', file: 'deps', ignored: 'nested/local.env', refused: true },
  { change: 'adds lib beside Lib', file: 'lib', ignored: 'local.env', sub: 'Lib' },
  { change: 'adds deps beside Deps', file: 'deps', ignored: 'local.env', sub: 'Deps/Lib' },
  { change: 'only removes the submodule', file: 'other', ignored: 'local.env', refused: false }
])('keeps $ignored in a submodule when the target $change', async (scenario) => {
  const { file, ignored, refused: exact, sub = 'deps/lib' } = scenario
  const identity = ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid']
  for (const path of [`${sub}/nested`, sub]) {
    git('init', '-q', path)
    writeFileSync(join(repo, path, '.gitignore'), '*.env\n')
    git('-C', path, 'add', '.gitignore')
    git('-C', path, ...identity, 'commit', '-qm', 'ignore local configs')
  }
  git('-C', sub, 'submodule', 'add', './nested', 'nested')
  git('-C', sub, ...identity, 'commit', '-qm', 'add nested')
  git('submodule', 'add', `./${sub}`, sub)
  git('submodule', 'absorbgitdirs')
  git('config', 'submodule.recurse', 'false')
  git('commit', '-qm', 'add lib')
  git('checkout', '-q', '-B', 'feat')
  git('rm', '-q', sub)
  rmSync(join(repo, sub.split('/')[0]), { recursive: true, force: true })
  mkdirSync(dirname(join(repo, file)), { recursive: true })
  writeFileSync(join(repo, file), 'replacement\n')
  git('add', file)
  git('commit', '-qm', 'drop lib')
  git('checkout', '-q', 'main')
  git('submodule', 'update', '-q', '--init', '--recursive')
  const localConfig = join(repo, sub, ignored)
  writeFileSync(localConfig, 'MINE=1\n')

  const refused = exact ?? existsSync(join(repo, file))
  git('config', 'core.ignorecase', 'false')
  const switching = switchToFeat()
  await (refused
    ? expect(switching).rejects.toThrow(
        `Commit, stash or clean the changes inside submodule ${sub} before switching branches.`
      )
    : switching)
  expect(git('branch', '--show-current')).toBe(refused ? 'main' : 'feat')
  expect(readFileSync(localConfig, 'utf8')).toBe('MINE=1\n')
})

it.each([
  [
    'error: The following untracked working tree files would be removed by checkout:\r\n\ta.env\r\n\tb c.env\r\nPlease move or remove them before you switch branches.\r\nAborting\r\n',
    'The following untracked working tree files would be removed by checkout: a.env, b c.env'
  ],
  [
    'error: Your local changes to the following files would be overwritten by checkout:\n\tapp.ts\nPlease commit your changes or stash them before you switch branches.\nAborting\n',
    null
  ]
])('reads the refusal in %j', (stderr, refusal) => {
  expect(parseCheckoutOverwriteRefusal(stderr)).toBe(refusal)
})

it.each([
  ['its name is taken by another branch', () => git('branch', 'release')],
  ['the config is locked', () => writeFileSync(join(repo, '.git', 'config.lock'), '')]
])('leaves the checkout alone when a remote branch cannot be created: %s', async (_name, block) => {
  git('remote', 'add', 'origin', repo)
  git('update-ref', 'refs/remotes/origin/release/2.0', 'feat')
  block()

  await expect(
    checkoutBranch(
      repo,
      'release/2.0',
      {},
      { kind: 'remote', startPoint: 'refs/remotes/origin/release/2.0' }
    )
  ).rejects.toThrow()

  expect(git('status', '--porcelain')).toBe('')
  expect(git('branch', '--list', 'release/2.0')).toBe('')
})
