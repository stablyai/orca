// Real Git: a commit Git cannot read must fail the diff, not show the file as added, deleted or empty.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readGitBlobAtOidPath } from '../diffs/git-blob-read'
import { getBranchDiff } from './branch-diff'
import { getCommitDiff } from './commit-diff'

installRealWorkerThreadChildProcesses()

const MISSING_OID = 'd'.repeat(40)

let repo: string
let parent: string
let head: string

const git = async (args: string[], cwd = repo) =>
  (
    await gitExecFileAsync(
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd }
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

  it('fails commit and branch diffs when either side is unreadable', async () => {
    const reads = [
      () => getCommitDiff(repo, { commitOid: head, parentOid: MISSING_OID, filePath: 'kept.txt' }),
      () =>
        getCommitDiff(repo, { commitOid: MISSING_OID, parentOid: parent, filePath: 'kept.txt' }),
      () => getBranchDiff(repo, { headOid: head, mergeBase: MISSING_OID, filePath: 'kept.txt' }),
      () => getBranchDiff(repo, { headOid: MISSING_OID, mergeBase: parent, filePath: 'kept.txt' })
    ]
    for (const read of reads) {
      await expect(read()).rejects.toThrow('could not read')
    }
  })

  it('fails when the commit exists but its tree was lost', async () => {
    const tree = await git(['rev-parse', `${parent}^{tree}`])
    await rm(join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))
    await expect(
      getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'kept.txt' })
    ).rejects.toThrow('could not read')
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
})

describe('a compared gitlink', () => {
  it('shows each side as its Subproject commit pointer, like the working-tree diff', async () => {
    // A real submodule's commit lives outside the superproject, so its object is missing here.
    const external = 'e'.repeat(40)
    await git(['update-index', '--cacheinfo', `160000,${external},sub`])
    await git(['commit', '-qm', 'bump'])
    const bumped = await git(['rev-parse', 'HEAD'])
    const pointer = (oid: string) => `Subproject commit ${oid}\n`

    expect(
      await getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'sub' })
    ).toMatchObject({ kind: 'text', originalContent: '', modifiedContent: pointer(parent) })
    const bump = {
      kind: 'text',
      originalContent: pointer(parent),
      modifiedContent: pointer(external)
    }
    expect(
      await getCommitDiff(repo, { commitOid: bumped, parentOid: head, filePath: 'sub' })
    ).toMatchObject(bump)
    expect(
      await getBranchDiff(repo, { headOid: bumped, mergeBase: head, filePath: 'sub' })
    ).toMatchObject(bump)
  })

  it('refuses a file inside a populated submodule that the enclosing tree would convert', async () => {
    // Why: the enclosing repository reads the submodule's attribute file as a plain file.
    await writeFile(join(repo, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n')
    await mkdir(join(repo, 'sub'))
    await writeFile(join(repo, 'sub', '.gitattributes'), '*.txt diff=t\n')
    await writeFile(join(repo, 'sub', 'a.txt'), 'inner\n')
    await git(['config', 'diff.t.textconv', 'tr a-z A-Z <'])
    await expect(
      getCommitDiff(repo, { commitOid: null, parentOid: parent, filePath: 'sub/a.txt' })
    ).rejects.toThrow('is inside the submodule')
  })

  it('reads a populated gitlink the index alone records, after `.gitmodules` is gone', async () => {
    await mkdir(join(repo, 'sub'))
    await git(['init', '-q'], join(repo, 'sub'))
    await writeFile(join(repo, 'sub', 'inner.txt'), 'inner\n')
    await git(['add', '.'], join(repo, 'sub'))
    await git(['commit', '-qm', 'inner'], join(repo, 'sub'))
    const inner = await git(['rev-parse', 'HEAD'], join(repo, 'sub'))
    await git(['update-index', '--add', '--cacheinfo', `160000,${inner},sub`])
    await git(['commit', '-qm', 'link'])
    const linked = await git(['rev-parse', 'HEAD'])
    await rm(join(repo, '.gitmodules'), { force: true })

    expect(
      await getCommitDiff(repo, {
        commitOid: null,
        parentOid: linked,
        filePath: 'sub'
      })
    ).toMatchObject({
      kind: 'text',
      originalContent: `Subproject commit ${inner}\n`,
      modifiedContent: `Subproject commit ${inner}\n`
    })
  })
})
