import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildCheckpointEnv } from './git-checkpoint-env'
import { preflightRestoreTargets } from './git-checkpoint-restore-preflight'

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
})
