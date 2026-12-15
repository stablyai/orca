import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import type * as GitStreamStdoutModule from '../../command-runner/git-stream-stdout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type * as GitExecFileModule from '../../command-runner/git-exec-file'
import { getLocalGitCapabilityCache } from '../../command-runner/host-routing/git-capability-state'
import { getStatus } from './status-read'
import { getConflictReviewEntries } from '../../../../shared/source-control/listing/source-control-section-order'

vi.mock('../../command-runner/git-stream-stdout', async (importOriginal) => {
  const actual = await importOriginal<typeof GitStreamStdoutModule>()
  return { ...actual, gitStreamStdout: vi.fn(actual.gitStreamStdout) }
})
vi.mock('../../command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFileModule>()
  return { ...actual, gitExecFileAsync: vi.fn(actual.gitExecFileAsync) }
})

let repo: string
let actualStreamModule: typeof GitStreamStdoutModule

beforeAll(async () => {
  actualStreamModule = await vi.importActual<typeof GitStreamStdoutModule>(
    '../../command-runner/git-stream-stdout'
  )
})

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'orca-status-limit-'))
  // Developer config such as status.renames or status.showUntrackedFiles must not change the rows.
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(repo, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Orca')
  git('config', 'user.email', 'orca@example.test')
  git('config', 'commit.gpgSign', 'false')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(gitStreamStdout).mockClear()
  vi.mocked(gitExecFileAsync).mockClear()
  getLocalGitCapabilityCache().clear()
  rmSync(repo, { recursive: true, force: true })
})

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
}

function indexOidOf(path: string): string {
  return execFileSync('git', ['rev-parse', `:${path}`], { cwd: repo, encoding: 'utf8' }).trim()
}

function write(path: string, text: string): void {
  writeFileSync(join(repo, path), text)
}

function gitCommands(): string[] {
  return [...vi.mocked(gitStreamStdout).mock.calls, ...vi.mocked(gitExecFileAsync).mock.calls].map(
    ([args]) => args.join(' ')
  )
}

function areaRows(entries: { area: string; path: string }[]): string[] {
  return entries.map((entry) => `${entry.area} ${entry.path}`)
}

it('lists a staged file that sorts after more than `limit` unstaged tracked changes', async () => {
  mkdirSync(join(repo, 'gen'))
  const generated = ['gen/1.ts', 'gen/2.ts', 'gen/3.ts']
  for (const path of [...generated, 'zz-release-notes.md']) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  for (const path of generated) {
    write(path, 'two\n')
  }
  write('zz-release-notes.md', 'two\n')
  git('add', 'zz-release-notes.md')

  const status = await getStatus(repo, { includeLineStats: false, limit: 2 })

  expect(status.didHitLimit).toBe(true)
  expect(status.entries).toHaveLength(3)
  expect(status.entries.filter((entry) => entry.area === 'staged')).toEqual([
    {
      path: 'zz-release-notes.md',
      status: 'modified',
      area: 'staged',
      indexOid: expect.any(String)
    }
  ])
  expect(gitCommands().filter((command) => command.startsWith('diff --cached'))).toHaveLength(1)
})

it('adds only unlisted staged rows and conflicts past the cap, with their kinds', async () => {
  for (const path of ['a1', 'a2', 'a3', 'z-conflict', 'z-edit', 'z-old']) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  git('checkout', '--quiet', '-b', 'other')
  write('z-conflict', 'theirs\n')
  write('z-edit', 'merged\n')
  git('commit', '--quiet', '-am', 'other')
  git('checkout', '--quiet', 'main')
  write('z-conflict', 'ours\n')
  git('commit', '--quiet', '-am', 'ours')
  expect(() => git('merge', '--quiet', 'other')).toThrow()
  // a1 is staged and listed under the cap; it must not be listed twice.
  write('a1', 'staged\n')
  git('add', 'a1')
  write('a2', 'two\n')
  write('a3', 'two\n')
  renameSync(join(repo, 'z-old'), join(repo, 'z-new'))
  git('add', 'z-old', 'z-new')

  const status = await getStatus(repo, { includeLineStats: false, limit: 3 })

  expect(status.didHitLimit).toBe(true)
  expect(status.entries).toEqual([
    { path: 'a1', status: 'modified', area: 'staged', indexOid: expect.any(String) },
    { path: 'a2', status: 'modified', area: 'unstaged', indexOid: expect.any(String) },
    { path: 'a3', status: 'modified', area: 'unstaged', indexOid: expect.any(String) },
    // Past-cap rows carry the index oid from the raw diff, matching porcelain's hI.
    { path: 'z-edit', status: 'modified', area: 'staged', indexOid: indexOidOf('z-edit') },
    { path: 'z-new', status: 'added', area: 'staged', indexOid: indexOidOf('z-new') },
    { path: 'z-old', status: 'deleted', area: 'staged', indexOid: expect.any(String) },
    {
      path: 'z-conflict',
      status: 'modified',
      area: 'unstaged',
      conflictKind: 'both_modified',
      conflictStatus: 'unresolved'
    }
  ])

  // At most `limit` staged rows and `limit` conflicts are added past the cap, each on its own quota.
  const tighter = await getStatus(repo, { includeLineStats: false, limit: 1 })
  expect(areaRows(tighter.entries)).toEqual(['staged a1', 'staged z-edit', 'unstaged z-conflict'])
  // The commit box's hasUnresolvedConflicts reads these rows.
  expect(getConflictReviewEntries(tighter.entries)).toEqual([
    { path: 'z-conflict', conflictKind: 'both_modified' }
  ])
})

it('does not add the delete half of a listed rename when diff.renames is off', async () => {
  for (const path of ['b1', 'b2', 'z-old']) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  git('config', 'diff.renames', 'false')
  git('config', 'status.renames', 'true')
  renameSync(join(repo, 'z-old'), join(repo, 'a-new'))
  git('add', 'z-old', 'a-new')
  write('b1', 'two\n')
  write('b2', 'two\n')

  const status = await getStatus(repo, { includeLineStats: false, limit: 2 })

  expect(status.didHitLimit).toBe(true)
  expect(areaRows(status.entries)).toEqual(['staged a-new', 'unstaged b1'])
})

it('keeps a staged gitlink past the cap that diff.ignoreSubmodules would hide', async () => {
  const commit = (seed: string): string =>
    execFileSync('git', ['hash-object', '-t', 'commit', '--stdin'], {
      cwd: repo,
      input: `tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor a <a@b> 0 +0000\ncommitter a <a@b> 0 +0000\n\n${seed}\n`
    })
      .toString()
      .trim()
  for (const path of ['a1', 'a2']) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('update-index', '--add', '--cacheinfo', `160000,${commit('one')},z-sub`)
  git('commit', '--quiet', '-m', 'base')
  git('update-index', '--cacheinfo', `160000,${commit('two')},z-sub`)
  git('config', 'diff.ignoreSubmodules', 'all')
  for (const path of ['a1', 'a2']) {
    write(path, 'two\n')
  }

  const status = await getStatus(repo, { includeLineStats: false, limit: 1 })

  expect(status.didHitLimit).toBe(true)
  expect(status.entries.slice(1)).toEqual([
    {
      path: 'z-sub',
      status: 'modified',
      area: 'staged',
      indexOid: expect.any(String),
      submodule: { commitChanged: true, trackedChanges: false, untrackedChanges: false }
    }
  ])
})

it('runs no index read when the cap was not hit or was hit among untracked rows', async () => {
  for (const path of ['a1', 'a2']) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  write('a1', 'two\n')
  git('add', 'a1')
  write('a2', 'two\n')

  const uncapped = await getStatus(repo, { includeLineStats: false })
  expect(uncapped.didHitLimit).toBeUndefined()
  expect(areaRows(uncapped.entries)).toEqual(['staged a1', 'unstaged a2'])

  for (const path of ['u1', 'u2', 'u3']) {
    write(path, 'new\n')
  }
  const cappedAmongUntracked = await getStatus(repo, { includeLineStats: false, limit: 3 })
  expect(cappedAmongUntracked.didHitLimit).toBe(true)
  expect(areaRows(cappedAmongUntracked.entries)).toEqual([
    'staged a1',
    'unstaged a2',
    'untracked u1'
  ])

  const commands = gitCommands()
  expect(commands.filter((command) => command.includes(' status --porcelain=v2 '))).toHaveLength(2)
  expect(commands.filter((command) => /^(diff|ls-files) /.test(command))).toEqual([])
})

function commitThenConflictOn(paths: string[], conflictPath: string): void {
  for (const path of paths) {
    write(path, 'one\n')
  }
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  git('checkout', '--quiet', '-b', 'other')
  write(conflictPath, 'theirs\n')
  git('commit', '--quiet', '-am', 'other')
  git('checkout', '--quiet', 'main')
  write(conflictPath, 'ours\n')
  git('commit', '--quiet', '-am', 'ours')
  expect(() => git('merge', '--quiet', 'other')).toThrow()
}

it('matches cwd-relative rows when the workspace is a repo subdirectory', async () => {
  mkdirSync(join(repo, 'sub'))
  commitThenConflictOn(
    ['sub/a1', 'sub/a2', 'sub/z-conflict', 'sub/z-edit', 'top'],
    'sub/z-conflict'
  )
  for (const path of ['sub/a1', 'sub/z-edit', 'top']) {
    write(path, 'staged\n')
  }
  git('add', 'sub/a1', 'sub/z-edit', 'top')
  write('sub/a2', 'two\n')

  const status = await getStatus(join(repo, 'sub'), { includeLineStats: false, limit: 2 })

  expect(status.didHitLimit).toBe(true)
  // `../top` sorts after the cap in porcelain order and lies outside the cwd, so it stays hidden.
  expect(status.entries).toEqual([
    { path: 'a1', status: 'modified', area: 'staged', indexOid: expect.any(String) },
    { path: 'a2', status: 'modified', area: 'unstaged', indexOid: expect.any(String) },
    { path: 'z-edit', status: 'modified', area: 'staged', indexOid: expect.any(String) },
    {
      path: 'z-conflict',
      status: 'modified',
      area: 'unstaged',
      conflictKind: 'both_modified',
      conflictStatus: 'unresolved'
    }
  ])
})

it('lists subdirectory rows relative to the workspace with status.relativePaths=false', async () => {
  mkdirSync(join(repo, 'pkg'))
  write('pkg/a.ts', 'one\n')
  write('pkg/b.ts', 'one\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'base')
  git('config', 'status.relativePaths', 'false')
  write('pkg/a.ts', 'two\n')

  const status = await getStatus(join(repo, 'pkg'), { includeLineStats: false })

  expect(status.entries.map((entry) => entry.path)).toEqual(['a.ts'])
})

it('keeps staged rows past the cap when the conflict-kind read fails', async () => {
  commitThenConflictOn(['a1', 'a2', 'z-conflict', 'z-edit'], 'z-conflict')
  write('z-edit', 'staged\n')
  git('add', 'z-edit')
  write('a1', 'two\n')
  write('a2', 'two\n')
  const actual = actualStreamModule
  vi.mocked(gitStreamStdout).mockImplementation((args, options) =>
    args[0] === 'ls-files'
      ? Promise.reject(new Error('ls-files failed'))
      : actual.gitStreamStdout(args, options)
  )

  const status = await getStatus(repo, { includeLineStats: false, limit: 2 })
  vi.mocked(gitStreamStdout).mockImplementation(actual.gitStreamStdout)

  expect(areaRows(status.entries)).toEqual(['unstaged a1', 'unstaged a2', 'staged z-edit'])
  expect(gitCommands()).toContain('ls-files -u -z --sparse')
})

it('reads conflicts without --sparse once Git rejects it as older than 2.35', async () => {
  commitThenConflictOn(['a1', 'a2', 'z-conflict'], 'z-conflict')
  write('a1', 'two\n')
  write('a2', 'two\n')
  const actual = actualStreamModule
  vi.mocked(gitStreamStdout).mockImplementation((args, options) =>
    args.includes('--sparse')
      ? Promise.reject(
          Object.assign(new Error("git exited with 129: error: unknown option `sparse'"), {
            code: 129
          })
        )
      : actual.gitStreamStdout(args, options)
  )

  const first = await getStatus(repo, { includeLineStats: false, limit: 1 })
  const second = await getStatus(repo, { includeLineStats: false, limit: 1 })
  vi.mocked(gitStreamStdout).mockImplementation(actual.gitStreamStdout)

  for (const status of [first, second]) {
    expect(areaRows(status.entries)).toEqual(['unstaged a1', 'unstaged z-conflict'])
  }
  // Only the first poll probes the flag; later polls skip a spawn that would fail again.
  expect(gitCommands().filter((command) => command.startsWith('ls-files'))).toEqual([
    'ls-files -u -z --sparse',
    'ls-files -u -z',
    'ls-files -u -z'
  ])
})
