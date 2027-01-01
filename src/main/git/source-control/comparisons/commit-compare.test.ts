// Real Git: a shallow-clone boundary commit must not diff against the empty tree as a root commit.
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getCommitCompare } from './commit-compare'

installRealWorkerThreadChildProcesses()

const tempDirs: string[] = []

async function git(cwd: string, args: string[]): Promise<string> {
  return (
    await gitExecFileAsync(
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd }
    )
  ).stdout.trim()
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => removeTree(dir)))
})

describe('getCommitCompare on shallow-clone boundaries', () => {
  it('refuses to diff a shallow boundary commit as a root commit, and compares normally once unshallowed', async () => {
    const origin = await createTempDir('orca-shallow-origin-')
    await git(origin, ['init', '-q', '-b', 'main'])
    await writeFile(join(origin, 'unchanged.txt'), 'base\n')
    await git(origin, ['add', '.'])
    await git(origin, ['commit', '-qm', 'initial'])
    const rootOid = await git(origin, ['rev-parse', 'HEAD'])

    await writeFile(join(origin, 'added.txt'), 'second\n')
    await git(origin, ['add', '.'])
    await git(origin, ['commit', '-qm', 'second'])

    const shallow = await createTempDir('orca-shallow-clone-')
    await git(shallow, ['clone', '-q', '--depth=1', pathToFileURL(origin).href, shallow])

    const boundary = await getCommitCompare(shallow, 'HEAD')
    expect(boundary.summary.status).toBe('error')
    expect(boundary.summary.baseRef).toBe('parent')
    expect(boundary.summary.errorMessage).toContain('shallow-clone boundary commit')
    expect(boundary.entries).toEqual([])

    await git(shallow, ['fetch', '-q', '--unshallow'])

    const unshallowed = await getCommitCompare(shallow, 'HEAD')
    expect(unshallowed.summary.status).toBe('ready')
    expect(unshallowed.summary.parentOid).toBe(rootOid)
    expect(unshallowed.entries.map((entry) => [entry.path, entry.status])).toEqual([
      ['added.txt', 'added']
    ])

    const trueRoot = await getCommitCompare(shallow, rootOid)
    expect(trueRoot.summary.status).toBe('ready')
    expect(trueRoot.summary.parentOid).toBeNull()
    expect(trueRoot.summary.baseRef).toBe('empty tree')
    expect(trueRoot.entries.map((entry) => [entry.path, entry.status])).toEqual([
      ['unchanged.txt', 'added']
    ])
  })
})
