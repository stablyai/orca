import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { removeTree } from '../../../../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { verifyWorkerCommitHistory } from './worker-required-commits'

installRealWorkerThreadChildProcesses()

it('refuses a sibling worktree commit until the target HEAD contains every input', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-required-')))
  const consumer = join(root, 'consumer')
  const git = async (...args: string[]) =>
    (
      await promisify(execFile)(
        'git',
        [
          '-c',
          'user.name=Worker',
          '-c',
          'user.email=worker@example.invalid',
          '-c',
          'commit.gpgSign=false',
          ...args
        ],
        { cwd: root }
      )
    ).stdout.trim()
  try {
    await git('init', '-q')
    await git('commit', '-qm', 'base', '--allow-empty')
    const base = await git('rev-parse', 'HEAD')
    await git('worktree', 'add', '-q', '--detach', consumer)
    await writeFile(join(root, 'api.txt'), 'v1')
    await git('add', 'api.txt')
    await git('commit', '-qm', 'API')
    const api = await git('rev-parse', 'HEAD')
    await expect(verifyWorkerCommitHistory(consumer, [base, api])).rejects.toThrow(api)
    expect(await git('-C', consumer, 'rev-parse', 'HEAD')).toBe(base)
    await git('-C', consumer, 'merge', '--ff-only', api)
    await expect(verifyWorkerCommitHistory(consumer, [base, api])).resolves.toBeUndefined()
    const shallow = join(root, 'foreign-shallow')
    await writeFile(shallow, `${api}\n`)
    try {
      vi.stubEnv('GIT_SHALLOW_FILE', shallow)
      await expect(verifyWorkerCommitHistory(consumer, [base])).resolves.toBeUndefined()
      vi.stubEnv('GIT_OBJECT_DIRECTORY', join(root, 'missing-objects'))
      vi.stubEnv('GIT_ALTERNATE_OBJECT_DIRECTORIES', join(root, 'missing-alternates'))
      await expect(verifyWorkerCommitHistory(consumer, [base])).resolves.toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
    const blob = await git('rev-parse', 'HEAD:api.txt')
    await expect(verifyWorkerCommitHistory(consumer, [blob])).rejects.toThrow(blob)
    // A graft can splice an unrelated commit into HEAD's history; ancestry must ignore it.
    await git('-C', consumer, 'checkout', '-q', '--orphan', 'unrelated')
    await git('-C', consumer, 'commit', '-qm', 'unrelated', '--allow-empty')
    const unrelated = await git('-C', consumer, 'rev-parse', 'HEAD')
    await mkdir(join(root, '.git', 'info'), { recursive: true })
    await writeFile(join(root, '.git', 'info', 'grafts'), `${unrelated} ${api}\n`)
    await git('-C', consumer, 'merge-base', '--is-ancestor', api, unrelated)
    await expect(verifyWorkerCommitHistory(consumer, [api])).rejects.toThrow(api)
    vi.stubEnv('GIT_GRAFT_FILE', join(root, '.git', 'info', 'grafts'))
    try {
      await expect(verifyWorkerCommitHistory(consumer, [api])).rejects.toThrow(api)
    } finally {
      vi.unstubAllEnvs()
    }
  } finally {
    await removeTree(root)
  }
})
