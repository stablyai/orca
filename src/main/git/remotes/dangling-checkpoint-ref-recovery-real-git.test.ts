import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pruneDanglingCheckpointRefs } from './dangling-checkpoint-ref-recovery'
import { gitFetch, gitPull } from './remote'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()

describe('recovering from dangling Orca checkpoint refs (real Git)', () => {
  let root = ''
  let remote = ''
  let work = ''
  let other = ''

  beforeEach(() => {
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    root = mkdtempSync(join(tmpdir(), 'orca-dangling-checkpoint-'))
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
    remote = join(root, 'remote.git')
    work = join(root, 'work')
    other = join(root, 'other')

    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    execFileSync('git', ['init', '-q', '-b', 'main', work])
    git(work, 'config', 'user.name', 'Orca Test')
    git(work, 'config', 'user.email', 'orca@example.invalid')
    writeFileSync(join(work, 'file.txt'), 'base\n')
    git(work, 'add', 'file.txt')
    git(work, 'commit', '-qm', 'base')
    git(work, 'remote', 'add', 'origin', remote)
    git(work, 'push', '-q', '-u', 'origin', 'main')
    git(work, 'switch', '-q', '-c', 'topic')
    git(work, 'push', '-q', '-u', 'origin', 'topic')

    git(root, 'clone', '-q', remote, 'other')
    git(other, 'config', 'user.name', 'Other')
    git(other, 'config', 'user.email', 'other@example.invalid')
    git(other, 'switch', '-q', 'topic')
    writeFileSync(join(other, 'file.txt'), 'remote\n')
    git(other, 'commit', '-qam', 'remote')
    git(other, 'push', '-q', 'origin', 'topic')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  function writeDanglingCheckpointRef(): void {
    const dir = join(work, '.git', 'refs', 'orca', 'checkpoints', 'session')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'turn-1'), `${'1'.repeat(40)}\n`)
  }

  it('drops only the unusable checkpoint ref and completes Fetch', async () => {
    writeDanglingCheckpointRef()
    git(work, 'update-ref', 'refs/orca/checkpoints/session/turn-2', 'HEAD')

    await gitFetch(work)

    expect(git(work, 'for-each-ref', 'refs/orca/checkpoints', '--format=%(refname)')).toBe(
      'refs/orca/checkpoints/session/turn-2'
    )
    expect(git(work, 'rev-parse', 'origin/topic')).toBe(git(other, 'rev-parse', 'HEAD'))
  })

  it('recovers Pull and moves the branch to the remote commit', async () => {
    writeDanglingCheckpointRef()

    await gitPull(work)

    expect(git(work, 'rev-parse', 'HEAD')).toBe(git(other, 'rev-parse', 'HEAD'))
    expect(git(work, 'for-each-ref', 'refs/orca/checkpoints', '--format=%(refname)')).toBe('')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps a checkpoint ref whose commit exists but cannot be read',
    async () => {
      const oid = git(work, 'commit-tree', 'HEAD^{tree}', '-m', 'checkpoint')
      git(work, 'update-ref', 'refs/orca/checkpoints/session/turn-2', oid)
      chmodSync(join(work, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), 0o000)
      writeDanglingCheckpointRef()

      await expect(gitFetch(work)).rejects.toThrow('Permission denied')

      expect(git(work, 'for-each-ref', 'refs/orca/checkpoints', '--format=%(refname)')).toBe(
        'refs/orca/checkpoints/session/turn-1\nrefs/orca/checkpoints/session/turn-2'
      )
    }
  )

  it('keeps a checkpoint ref whose pack lost its index', async () => {
    const oid = git(work, 'commit-tree', 'HEAD^{tree}', '-m', 'checkpoint')
    git(work, 'update-ref', 'refs/orca/checkpoints/session/turn-2', oid)
    const packBase = join(work, '.git', 'objects', 'pack', 'pack')
    const packHash = execFileSync('git', ['pack-objects', '-q', packBase], {
      cwd: work,
      encoding: 'utf8',
      input: `${oid}\n`
    }).trim()
    git(work, 'prune-packed')
    renameSync(`${packBase}-${packHash}.idx`, join(root, 'moved.idx'))

    await expect(gitFetch(work)).rejects.toThrow('bad object refs/orca/checkpoints/session/turn-2')

    expect(git(work, 'for-each-ref', 'refs/orca/checkpoints', '--format=%(refname)')).toBe(
      'refs/orca/checkpoints/session/turn-2'
    )
  })

  it('deletes nothing in a partial clone and reports the original error', async () => {
    git(work, 'config', 'remote.origin.promisor', 'true')
    writeDanglingCheckpointRef()

    await expect(gitFetch(work)).rejects.toThrow('bad object refs/orca/checkpoints/session/turn-1')

    expect(git(work, 'for-each-ref', 'refs/orca/checkpoints', '--format=%(refname)')).toBe(
      'refs/orca/checkpoints/session/turn-1'
    )
  })

  it('leaves a symbolic checkpoint ref and its target alone', async () => {
    const missingOid = '1'.repeat(40)
    writeFileSync(join(work, '.git', 'refs', 'heads', 'missing-target'), `${missingOid}\n`)
    git(work, 'symbolic-ref', 'refs/orca/checkpoints/session/alias', 'refs/heads/missing-target')

    await expect(pruneDanglingCheckpointRefs(work, {})).resolves.toBe(0)

    expect(git(work, 'symbolic-ref', 'refs/orca/checkpoints/session/alias')).toBe(
      'refs/heads/missing-target'
    )
    expect(readFileSync(join(work, '.git', 'refs', 'heads', 'missing-target'), 'utf8').trim()).toBe(
      missingOid
    )
  })
})
