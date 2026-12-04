import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { utils as ssh2Utils } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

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

// An SSH signing key keeps the fixture off GnuPG, which this repo's real-Git tests cannot assume.
async function configureSshSigning(): Promise<void> {
  const key = ssh2Utils.generateKeyPairSync('ed25519')
  const keyPath = join(scratchDir, 'signing-key')
  await writeFile(keyPath, key.private, { mode: 0o600 })
  await git(['config', 'gpg.format', 'ssh'])
  // Pin the default signer so a global gpg.ssh.program (e.g. op-ssh-sign) cannot take over.
  await git(['config', 'gpg.ssh.program', 'ssh-keygen'])
  await git(['config', 'user.signingkey', keyPath])
  await git(['config', 'commit.gpgsign', 'true'])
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
  await configureSshSigning()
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
