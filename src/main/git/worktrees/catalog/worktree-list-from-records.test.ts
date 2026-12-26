import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import { git } from './core-worktree-repo.test-fixture'
import {
  WorktreeRecordsUnreadableError,
  listWorktreesFromRecordsWhileDistroStopped,
  mayWorktreeWorkStartDistro,
  rememberListedPrunableWorktrees
} from './worktree-list-from-records'
import { readWorktreeList } from './worktree-list-reader'

const inStoppedDistro = (path: string): boolean => path.includes('/stopped/')
const wslAnswer = vi.hoisted((): { state: 'stopped' | 'unverifiable' } => ({ state: 'stopped' }))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  blockedWslDistroForPath: async (path: string) =>
    inStoppedDistro(path) ? { distro: 'Ubuntu', state: wslAnswer.state } : null,
  wslDistroForPath: (path: string) => (inStoppedDistro(path) ? 'Ubuntu' : null),
  wslGitDistroForPath: () => null
}))
vi.mock('../../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false,
  readWslDistroRegistrationsShared: async () => null
}))
const wslHere = vi.hoisted((): { installed: boolean } => ({ installed: true }))
vi.mock('../../../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => !wslHere.installed
}))

let root = ''
let repo = ''

const recorded = () => listWorktreesFromRecordsWhileDistroStopped(repo, {})
const unmarked = async () =>
  (await recorded())?.map(({ uncheckedInWslDistro: _marker, ...worktree }) => worktree)

function commit(cwd: string, text: string): void {
  writeFileSync(join(cwd, 'file.txt'), text)
  git(cwd, ['add', '.'])
  git(cwd, ['commit', '--quiet', '-m', text])
}

beforeEach(() => {
  wslHere.installed = true
  wslAnswer.state = 'stopped'
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-worktree-records-')))
  repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '--quiet', '-b', 'main'])
  commit(repo, 'one')
  commit(repo, 'two')
})

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

it('lists every kind of worktree the way Git does', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  git(repo, ['worktree', 'add', '--quiet', '--detach', join(root, 'stopped/detached'), 'HEAD~1'])
  git(repo, ['worktree', 'add', '--quiet', '-b', 'kept', join(root, 'stopped/locked')])
  git(repo, ['worktree', 'lock', '--reason', 'on a disk', join(root, 'stopped/locked')])
  git(repo, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  git(repo, ['worktree', 'add', '--quiet', '-b', 'gone', join(root, 'gone')])
  rmSync(join(root, 'gone'), { recursive: true })

  const unborn = join(root, 'stopped/unborn')
  git(repo, ['worktree', 'add', '--quiet', '--detach', unborn])
  git(unborn, ['symbolic-ref', 'HEAD', 'refs/heads/unborn'])

  const rebasing = join(root, 'stopped/rebasing')
  git(repo, ['worktree', 'add', '--quiet', '-b', 'rebasing', rebasing, 'HEAD~1'])
  commit(rebasing, 'conflicting')
  expect(() => git(rebasing, ['rebase', 'main'])).toThrow()

  const listed = await readWorktreeList(repo)
  expect(listed).toHaveLength(8)
  expect(await unmarked()).toEqual(listed)
})

it('lists a detached main checkout and a bare one the way Git does', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  git(repo, ['checkout', '--quiet', '--detach'])
  expect(await unmarked()).toEqual(await readWorktreeList(repo))
  git(repo, ['config', 'core.bare', 'true'])
  expect(await unmarked()).toEqual(await readWorktreeList(repo))
})

it('keeps a worktree it may not look at, and marks only that one', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  git(repo, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  rmSync(join(root, 'stopped'), { recursive: true })

  const rows = await recorded()
  expect(
    rows?.map(({ branch, prunable, uncheckedInWslDistro }) => [
      branch,
      prunable,
      uncheckedInWslDistro
    ])
  ).toEqual([
    ['refs/heads/main', undefined, undefined],
    ['refs/heads/here', undefined, undefined],
    ['refs/heads/topic', undefined, 'Ubuntu']
  ])
})

it('keeps a folder missing that the last real listing saw missing', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  rmSync(join(root, 'stopped'), { recursive: true })
  rememberListedPrunableWorktrees(repo, await readWorktreeList(repo))
  expect((await recorded())?.[1]?.prunable).toBe(true)
})

it('leaves the listing to Git when no worktree is in a stopped distro', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  expect(await recorded()).toBeNull()
})

it.skipIf(process.platform === 'win32')(
  'never hands a repo with an unreadable record to Git while a distro may be stopped',
  async () => {
    git(repo, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
    const record = join(repo, '.git/worktrees/here/gitdir')
    renameSync(record, `${record}.kept`)
    symlinkSync('gitdir', record)
    await expect(recorded()).rejects.toThrow(WorktreeRecordsUnreadableError)
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    expect(await mayWorktreeWorkStartDistro(repo)).toBe('unconfirmed')
    vi.unstubAllGlobals()
    wslHere.installed = false
    expect(await recorded()).toBeNull()
    renameSync(`${record}.kept`, record)
    expect(await recorded()).toBeNull()
  }
)

it('finds the records from a folder inside the repo', async () => {
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  const inside = join(repo, 'inside')
  mkdirSync(inside)
  const rows = await listWorktreesFromRecordsWhileDistroStopped(inside, {})
  expect(rows?.map(({ branch }) => branch)).toEqual(['refs/heads/main', 'refs/heads/topic'])
})

it('reads the sparse state from the records', async () => {
  const sparse = join(root, 'stopped/sparse')
  git(repo, ['worktree', 'add', '--quiet', '-b', 'sparse', sparse])
  git(sparse, ['sparse-checkout', 'set', 'docs'])
  rmSync(join(root, 'stopped'), { recursive: true })
  expect((await recorded())?.[1]?.isSparse).toBe(true)
})

it('says a distro is stopped only when WSL says so', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  git(repo, ['worktree', 'add', '--quiet', '-b', 'here', join(root, 'here')])
  expect(await mayWorktreeWorkStartDistro(repo)).toBe(false)
  git(repo, ['worktree', 'add', '--quiet', '-b', 'topic', join(root, 'stopped/topic')])
  expect(await mayWorktreeWorkStartDistro(repo)).toBe('stopped')
  wslAnswer.state = 'unverifiable'
  expect(await mayWorktreeWorkStartDistro(repo)).toBe('unconfirmed')
})
