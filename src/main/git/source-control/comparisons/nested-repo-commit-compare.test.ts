// Real Git: a blamed commit from a nested repo opens there, and the repo path cannot leave the worktree.
import { access, chmod, mkdir, mkdtemp, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getCommitCompare } from './commit-compare'
import { getCommitDiff } from './commit-diff'
import { getBlame } from '../blame/git-blame-read'

installRealWorkerThreadChildProcesses()

let root: string
let outer: string
let outside: string
let innerHead: string
let innerParent: string
let inner: string

const git = async (cwd: string, args: string[]) =>
  (
    await gitExecFileAsync(
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd }
    )
  ).stdout.trim()

async function initRepoWithCommit(dir: string, file: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  await git(dir, ['init', '-q'])
  await writeFile(join(dir, file), 'one\n')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-qm', 'first'])
  return git(dir, ['rev-parse', 'HEAD'])
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-nested-repo-commit-'))
  outer = join(root, 'outer')
  outside = join(root, 'outside')
  await initRepoWithCommit(outer, 'top.txt')
  inner = join(outer, 'vendor', 'lib')
  innerParent = await initRepoWithCommit(inner, 'keep.txt')
  await mkdir(join(inner, 'src'))
  await writeFile(join(inner, 'src', 'a.txt'), 'inner\n')
  await writeFile(join(inner, 'keep.txt'), 'two\n')
  await git(inner, ['add', '.'])
  await git(inner, ['commit', '-qm', 'inner change'])
  innerHead = await git(inner, ['rev-parse', 'HEAD'])
  // Holds the inner commits, so only containment can refuse it.
  await git(root, ['clone', '-q', inner, outside])
  await symlink(outside, join(outer, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
})

afterEach(async () => {
  await removeTree(root)
})

describe('a commit from a nested repo', () => {
  it('resolves in the nested repo with repo-relative paths and readable diffs', async () => {
    expect((await getCommitCompare(outer, innerHead)).summary.status).toBe('invalid-commit')

    const result = await getCommitCompare(outer, innerHead, {}, 'vendor/lib')
    expect(result.summary).toMatchObject({
      status: 'ready',
      commitOid: innerHead,
      parentOid: innerParent
    })
    expect(result.entries.map((entry) => entry.path).sort()).toEqual(['keep.txt', 'src/a.txt'])

    expect(
      await getCommitDiff(outer, {
        commitOid: innerHead,
        parentOid: innerParent,
        filePath: 'keep.txt',
        repoSubpath: 'vendor/lib'
      })
    ).toMatchObject({ kind: 'text', originalContent: 'one\n', modifiedContent: 'two\n' })
  })

  it('rejects repo paths that leave the worktree', async () => {
    // IPC args are unvalidated, so non-strings must refuse rather than throw or pick the outer repo.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliberately mistyped to mimic unvalidated IPC input.
    const malformed = [{}, false, 0, null] as unknown as string[]
    const escapes = ['../outside', outside, 'escape', 'vendor/../../outside', 'vendor\0lib']
    for (const repoSubpath of [...escapes, ...malformed]) {
      await expectRefused(repoSubpath)
    }
  })
})

/** Commit compare and commit diff both refuse to run git at `repoSubpath`. */
async function expectRefused(repoSubpath: string): Promise<void> {
  const compare = await getCommitCompare(outer, innerHead, {}, repoSubpath)
  expect(compare.summary.status).toBe('invalid-commit')
  expect(compare.summary.errorMessage).not.toContain(root)
  await expect(
    getCommitDiff(outer, {
      commitOid: innerHead,
      parentOid: innerParent,
      filePath: 'keep.txt',
      repoSubpath
    })
  ).rejects.toThrow('Access denied')
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Commits a bare clone of the inner repo into the outer repo at vendor/evil, with a config whose
 * textconv writes a marker file and a tracked keep.txt for blame. `fakeWorktree` sets core.worktree.
 */
async function commitBareRepo(fakeWorktree: string | null): Promise<{ marker: string }> {
  const bare = join(outer, 'vendor', 'evil')
  // Git for Windows runs textconv through sh, which reads backslashes as escapes.
  const marker = join(root, 'textconv-ran').replace(/\\/g, '/')
  const script = join(root, 'textconv.sh').replace(/\\/g, '/')
  await writeFile(script, `#!/bin/sh\ntouch ${shellQuote(marker)}\ncat "$1"\n`)
  await chmod(script, 0o755)
  await git(root, ['clone', '-q', '--bare', inner, bare])
  await git(bare, ['config', 'diff.evil.textconv', shellQuote(script)])
  if (fakeWorktree !== null) {
    await git(bare, ['config', 'core.bare', 'false'])
    await git(bare, ['config', 'core.worktree', fakeWorktree])
  }
  await mkdir(join(bare, 'info'), { recursive: true })
  await writeFile(join(bare, 'info', 'attributes'), '* diff=evil\n')
  await writeFile(join(bare, 'keep.txt'), 'two\n')
  await git(outer, ['add', 'vendor/evil'])
  await git(outer, ['commit', '-qm', 'vendor a bare repo'])
  expect(await git(outer, ['ls-files', 'vendor/evil/config', 'vendor/evil/keep.txt'])).toBe(
    'vendor/evil/config\nvendor/evil/keep.txt'
  )
  return { marker }
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

describe('nested repo paths that are not worktree roots', () => {
  it.each([
    ['a tracked bare repo', null],
    ['a tracked bare repo faking a worktree', '.']
  ])('refuses %s without running its textconv', async (_name, fakeWorktree) => {
    const { marker } = await commitBareRepo(fakeWorktree)
    await expectRefused('vendor/evil')
    expect(await exists(marker)).toBe(false)
  })

  it('refuses a .git directory and a plain subdirectory of a nested repo', async () => {
    await expectRefused('vendor/lib/.git')
    await expectRefused('vendor/lib/src')
  })

  it('accepts a gitdir-file worktree but refuses a symlinked .git', async () => {
    await git(inner, ['worktree', 'add', '-q', '--detach', join(outer, 'linked'), innerHead])
    const compare = await getCommitCompare(outer, innerHead, {}, 'linked')
    expect(compare.summary).toMatchObject({ status: 'ready', commitOid: innerHead })
    expect(
      await getCommitDiff(outer, {
        commitOid: innerHead,
        parentOid: innerParent,
        filePath: 'keep.txt',
        repoSubpath: 'linked'
      })
    ).toMatchObject({ kind: 'text', originalContent: 'one\n', modifiedContent: 'two\n' })

    await mkdir(join(outer, 'symlinked'))
    await symlink(
      join(inner, '.git'),
      join(outer, 'symlinked', '.git'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expectRefused('symlinked')
  })

  // Windows refuses newlines in file names.
  it.skipIf(process.platform === 'win32')('blame frames a root path with a newline', async () => {
    const rootRepo = join(root, 'with\nnewline')
    await initRepoWithCommit(rootRepo, 'root.txt')
    expect(await getBlame(rootRepo, 'root.txt')).toMatchObject({ kind: 'ready', repoSubpath: '' })
  })

  it('blame trusts a symlinked .git only at the selected root', async () => {
    const linkDir = process.platform === 'win32' ? 'junction' : 'dir'
    const rootRepo = join(root, 'root-repo')
    await initRepoWithCommit(rootRepo, 'root.txt')
    await rename(join(rootRepo, '.git'), join(root, 'root-repo-meta'))
    await symlink(join(root, 'root-repo-meta'), join(rootRepo, '.git'), linkDir)
    expect(await getBlame(rootRepo, 'root.txt')).toMatchObject({ kind: 'ready', repoSubpath: '' })

    await mkdir(join(outer, 'symlinked'))
    await writeFile(join(outer, 'symlinked', 'keep.txt'), 'two\n')
    await symlink(join(inner, '.git'), join(outer, 'symlinked', '.git'), linkDir)
    expect(await getBlame(outer, 'symlinked/keep.txt')).toEqual({ kind: 'unavailable' })
  })

  it('blame returns unavailable for a tracked bare repo faking any worktree and keeps legitimate owners', async () => {
    await git(inner, ['worktree', 'add', '-q', '--detach', join(outer, 'linked'), innerHead])
    for (const [filePath, repoSubpath] of [
      ['top.txt', ''],
      ['vendor/lib/keep.txt', 'vendor/lib'],
      ['linked/keep.txt', 'linked']
    ]) {
      expect(await getBlame(outer, filePath)).toMatchObject({ kind: 'ready', repoSubpath })
    }
    for (const fakeWorktree of ['.', '../..', '../../..']) {
      await commitBareRepo(fakeWorktree)
      expect(await getBlame(outer, 'vendor/evil/keep.txt')).toEqual({ kind: 'unavailable' })
      await git(outer, ['reset', '-q', '--hard', 'HEAD~1'])
      await removeTree(join(outer, 'vendor', 'evil'))
    }
  })
})
