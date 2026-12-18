// Real Git: a blamed commit from a nested repo opens there, and the repo path cannot leave the worktree.
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getCommitCompare } from './commit-compare'
import { getCommitDiff } from './commit-diff'

installRealWorkerThreadChildProcesses()

let root: string
let outer: string
let outside: string
let innerHead: string
let innerParent: string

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
  const inner = join(outer, 'vendor', 'lib')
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
  })
})
