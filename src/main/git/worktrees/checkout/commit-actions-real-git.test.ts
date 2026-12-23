import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { configureSshSigning } from '../../ssh-signing-real-git.test-fixture'

import { readOperationInProgress } from '../../source-control/mutations/git-conflict-operation'
import { applyCommit, recoverSequencer } from './commit-actions'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function commitFile(name: string, content: string, message: string): Promise<string> {
  await writeFile(join(repoPath, name), content)
  await git(['add', name])
  await git(['commit', '-q', '-m', message])
  return git(['rev-parse', 'HEAD'])
}

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-commit-actions-'))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'])
  await git(['config', 'user.email', 'commit-actions@example.invalid'])
  await git(['config', 'user.name', 'Commit Actions'])
  // The reported trigger: log.showSignature makes `git show` also print the signature.
  await git(['config', 'log.showSignature', 'true'])
  configureSshSigning(repoPath)
  await git(['config', 'commit.gpgsign', 'true'])
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('applyCommit against the real Git binary', () => {
  it('reverts a signed commit while log.showSignature is on', async () => {
    const base = await commitFile('one.txt', 'one\n', 'one')
    const signed = await commitFile('two.txt', 'two\n', 'two')
    expect(await git(['cat-file', '-p', signed])).toContain('BEGIN SSH SIGNATURE')

    const result = await applyCommit(repoPath, 'revert', signed)

    expect(result.outcome).toBe('landed')
    expect(await git(['rev-parse', 'HEAD'])).toBe(result.commitId)
    expect(await git(['rev-parse', 'HEAD~1'])).toBe(signed)
    expect(await git(['rev-parse', 'HEAD~2'])).toBe(base)
  })
})

describe('applyCommit empty revert against the real Git binary', () => {
  it('reports a revert of an already reverted commit as empty, keeping unrelated changes', async () => {
    await commitFile('one.txt', 'one\n', 'one')
    const target = await commitFile('two.txt', 'two\n', 'two')
    await commitFile('three.txt', 'three\n', 'three')
    expect((await applyCommit(repoPath, 'revert', target)).outcome).toBe('landed')
    const head = await git(['rev-parse', 'HEAD'])
    await writeFile(join(repoPath, 'three.txt'), 'edited\n')
    await writeFile(join(repoPath, 'untracked.txt'), 'new\n')

    const result = await applyCommit(repoPath, 'revert', target)

    expect(result).toEqual({
      outcome: 'empty',
      message: 'Nothing to revert; the changes are already undone.'
    })
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await git(['status', '--porcelain'])).toBe('M three.txt\n?? untracked.txt')
  })

  it('refuses a revert retried while a multi-commit revert is paused at that commit', async () => {
    await commitFile('one.txt', 'one\n', 'one')
    const target = await commitFile('two.txt', 'two\n', 'two')
    const second = await commitFile('three.txt', 'three\n', 'three')
    const third = await commitFile('four.txt', 'four\n', 'four')
    await git(['revert', '--no-edit', target])
    await expect(git(['revert', '--no-edit', second, target, third])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    const result = await applyCommit(repoPath, 'revert', target)

    expect(result).toEqual({
      outcome: 'refused',
      message: 'Finish or abort the revert in progress before trying again.'
    })
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toContain('two')
  })
})

describe('paused cherry-pick sequence against the real Git binary', () => {
  it('refuses a Continue that would drop the step Git refused over local changes', async () => {
    await commitFile('a.txt', 'base\n', 'base a')
    await commitFile('b.txt', 'base\n', 'base b')
    await git(['checkout', '-q', '-b', 'side'])
    await commitFile('a.txt', 'side\n', 'side a')
    await commitFile('b.txt', 'side\n', 'side b')
    await git(['checkout', '-q', '-'])
    await writeFile(join(repoPath, 'b.txt'), 'local\n')
    await expect(git(['cherry-pick', 'HEAD..side'])).rejects.toThrow()
    const head = await git(['rev-parse', 'HEAD'])

    expect(await readOperationInProgress(repoPath)).toBe('cherry-pick')
    await expect(recoverSequencer(repoPath, 'cherry-pick', 'continue')).rejects.toThrow(
      /would skip it/
    )
    expect(await git(['rev-parse', 'HEAD'])).toBe(head)
    expect(await readFile(join(repoPath, '.git', 'sequencer', 'todo'), 'utf8')).toMatch(
      /^pick \S+ side b\n/
    )
  })
})

describe('shallow-clone boundary revert guard against the real Git binary', () => {
  it('refuses reverting a shallow-clone boundary commit whose real parent is missing', async () => {
    await commitFile('keep.txt', 'v1\n', 'initial')
    await commitFile('edit.txt', 'v2\n', 'second')

    const shallowPath = join(repoPath, '..', 'shallow-clone')
    await execFileAsync('git', ['clone', '--depth=1', `file://${repoPath}`, shallowPath], {
      env: gitEnv
    })
    const shallowHead = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath, env: gitEnv })
    ).stdout.trim()

    const result = await applyCommit(shallowPath, 'revert', shallowHead)

    expect(result).toEqual({
      outcome: 'refused',
      message:
        "Can't revert a shallow-clone boundary commit because its parent isn't in local history. Fetch more history first."
    })
    const headAfter = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: shallowPath, env: gitEnv })
    ).stdout.trim()
    expect(headAfter).toBe(shallowHead)
  })
})
