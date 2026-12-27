// Real Git: a commit Git cannot read must fail the diff, not show the file as added, deleted or empty.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getDiff } from '../diffs/file-diff'
import { readGitBlobAtOidPath } from '../diffs/git-blob-read'
import { getBranchCompare } from './branch-compare'
import { getBranchDiff } from './branch-diff'
import { getCommitDiff } from './commit-diff'

installRealWorkerThreadChildProcesses()

const MISSING_OID = 'd'.repeat(40)

let repo: string
let parent: string
let head: string

const git = async (args: string[]) =>
  (
    await gitExecFileAsync(
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: repo }
    )
  ).stdout.trim()

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'orca-unreadable-compared-commit-'))
  await git(['init', '-q'])
  await writeFile(join(repo, 'kept.txt'), 'one\n')
  await mkdir(join(repo, 'dir'))
  await writeFile(join(repo, 'dir', 'inner.txt'), 'inner\n')
  await git(['add', '.'])
  await git(['commit', '-qm', 'first'])
  parent = await git(['rev-parse', 'HEAD'])
  await writeFile(join(repo, 'kept.txt'), 'two\n')
  await writeFile(join(repo, 'added.txt'), 'new\n')
  await git(['add', '.'])
  await git(['update-index', '--add', '--cacheinfo', `160000,${parent},sub`])
  await git(['commit', '-qm', 'second'])
  head = await git(['rev-parse', 'HEAD'])
})

afterEach(async () => {
  await removeTree(repo)
})

describe('a compared commit Git cannot read', () => {
  it('is a failed read, not an absent path', async () => {
    // Git words a missing oid both ways, depending on whether the path is on disk.
    for (const filePath of ['kept.txt', 'never-there.txt']) {
      expect(await readGitBlobAtOidPath(repo, MISSING_OID, filePath)).toMatchObject({
        exists: false,
        failed: true
      })
    }
    expect(await readGitBlobAtOidPath(repo, parent, 'added.txt')).toMatchObject({
      exists: false,
      failed: false
    })
  })

  it('fails when the commit exists but its tree was lost', async () => {
    const tree = await git(['rev-parse', `${parent}^{tree}`])
    await rm(join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))
    await expect(
      getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'kept.txt' })
    ).rejects.toThrow('could not read')
  })

  it('does not show a tracked file as added when the index or HEAD names a missing blob', async () => {
    const blob = await git(['rev-parse', 'HEAD:kept.txt'])
    await rm(join(repo, '.git', 'objects', blob.slice(0, 2), blob.slice(2)))
    await writeFile(join(repo, 'kept.txt'), 'edited\n')

    await expect(getDiff(repo, 'kept.txt', false)).rejects.toThrow('could not read')
    await git(['add', 'kept.txt'])
    await expect(getDiff(repo, 'kept.txt', true)).rejects.toThrow('could not read')
  })

  it('keeps empty sides for absent paths, root commits and directories', async () => {
    expect(
      await getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'added.txt' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: 'new\n' })
    expect(
      await getBranchDiff(repo, { headOid: head, mergeBase: parent, filePath: 'added.txt' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: 'new\n' })
    expect(
      await getCommitDiff(repo, { commitOid: parent, parentOid: null, filePath: 'kept.txt' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: 'one\n' })
    expect(
      await getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'dir' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: '' })
    expect(
      await getBranchDiff(repo, { headOid: head, mergeBase: parent, filePath: 'dir' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: '' })
  })

  it('fails branch compare when merge-base hits an unreadable commit', async () => {
    const headBranch = await git(['branch', '--show-current'])
    await git(['checkout', '--orphan', 'unrelated'])
    await git(['rm', '-rf', '.'])
    await writeFile(join(repo, 'orphan.txt'), 'alone\n')
    await git(['add', 'orphan.txt'])
    await git(['commit', '-qm', 'orphan'])
    await git(['checkout', headBranch])
    expect((await getBranchCompare(repo, 'unrelated')).summary.status).toBe('no-merge-base')

    await git(['branch', 'base', parent])
    await rm(join(repo, '.git', 'objects', parent.slice(0, 2), parent.slice(2)))

    const unreadableMergeBase = await getBranchCompare(repo, 'base')
    expect(unreadableMergeBase.summary.status).toBe('error')
    expect(unreadableMergeBase.summary.errorMessage).toContain('Not a valid commit name')
  })
})
