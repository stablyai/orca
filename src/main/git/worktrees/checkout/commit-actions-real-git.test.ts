import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { configureSshSigning } from '../../ssh-signing-real-git.test-fixture'

import { applyCommit } from './commit-actions'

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
