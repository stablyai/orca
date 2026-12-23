import { execFile } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCheckpointEnv } from './git-checkpoint-env'
import type * as FileIdentity from './git-checkpoint-file-identity'
import { snapshotDirectoryTree } from './git-checkpoint-file-identity'
import { preflightRestoreTargets } from './git-checkpoint-restore-preflight'

vi.mock('./git-checkpoint-file-identity', async (original) => {
  const actual = await original<typeof FileIdentity>()
  return { ...actual, snapshotDirectoryTree: vi.fn(actual.snapshotDirectoryTree) }
})
const actualFileIdentity = await vi.importActual<typeof FileIdentity>(
  './git-checkpoint-file-identity'
)

const execFileAsync = promisify(execFile)
let repo = ''

beforeEach(async () => {
  repo = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-ckpt-preflight-')))
  await execFileAsync('git', ['init', '-q'], { cwd: repo })
  await writeFile(path.join(repo, '.gitignore'), 'nested\n')
  await mkdir(path.join(repo, 'dir'))
})

afterEach(async () => {
  await rm(repo, { recursive: true, force: true })
})

const preflight = (relPaths: string[]) =>
  preflightRestoreTargets({
    target: { cwd: repo },
    topLevel: repo,
    relPaths,
    wslDistro: undefined,
    longPaths: [],
    scratchEnv: buildCheckpointEnv(),
    lfsFilters: []
  })

describe('preflightRestoreTargets', () => {
  // Windows lstat of a path under a file fails with ENOENT, not ENOTDIR.
  it('refuses an ignored file that sits where a checkpoint directory belongs', async () => {
    await writeFile(path.join(repo, 'dir', 'nested'), 'precious\n')
    await expect(preflight(['dir/nested/leaf.txt'])).rejects.toThrow(
      'Cannot restore checkpoint: ignored file "dir/nested" blocks a checkpoint directory and would be permanently deleted.'
    )
  })

  it('allows missing files under existing and missing directories', async () => {
    await expect(preflight(['dir/missing.txt', 'gone/deeper/missing.txt'])).resolves.toEqual(
      new Map()
    )
  })

  it('refuses an ancestor that became an ignored file while a colliding directory was snapshotted', async () => {
    await mkdir(path.join(repo, 'a'))
    await writeFile(path.join(repo, 'a', 'tracked'), 'tracked\n')
    await mkdir(path.join(repo, 'col'))
    // Ignores a file named "a" but not the directory, so only a fresh lookup finds the blocker.
    await appendFile(path.join(repo, '.git', 'info', 'exclude'), 'a\n!a/\n')
    vi.mocked(snapshotDirectoryTree).mockImplementationOnce(async (hostPath) => {
      await rm(path.join(repo, 'a'), { recursive: true })
      await writeFile(path.join(repo, 'a'), 'precious\n')
      return actualFileIdentity.snapshotDirectoryTree(hostPath)
    })
    await expect(preflight(['a/tracked/leaf.txt', 'col'])).rejects.toThrow(
      'Cannot restore checkpoint: ignored file "a" blocks a checkpoint directory and would be permanently deleted.'
    )
  })
})
