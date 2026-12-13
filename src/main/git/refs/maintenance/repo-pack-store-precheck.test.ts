import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readRepoCommonDirFromGit } from '../../worktrees/catalog/worktree-list-reader'
import { createLocalRepoRefMaintenanceTarget } from './local-repo-ref-maintenance'
import {
  clearRepoPackIndexMaintenanceCache,
  maintainRepoPackIndex
} from './repo-pack-index-maintenance'

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('../../worktrees/catalog/worktree-list-reader', () => ({
  readRepoCommonDirFromGit: vi.fn()
}))

describe('pack maintenance small-store gate', () => {
  let repoPath: string
  let commonDir: string
  const span = { setAttribute: vi.fn() }

  beforeEach(() => {
    repoPath = mkdtempSync(join(tmpdir(), 'orca-pack-precheck-'))
    commonDir = join(repoPath, '.git')
    const packDir = join(commonDir, 'objects', 'pack')
    mkdirSync(packDir, { recursive: true })
    for (const name of ['a', 'b', 'c']) {
      writeFileSync(join(packDir, `pack-${name}.pack`), '')
      writeFileSync(join(packDir, `pack-${name}.idx`), '')
    }
    vi.mocked(gitExecFileAsync).mockClear()
    vi.mocked(readRepoCommonDirFromGit).mockResolvedValue(commonDir)
    clearRepoPackIndexMaintenanceCache()
  })

  afterEach(() => {
    rmSync(repoPath, { recursive: true, force: true })
  })

  it('skips the repack phase without launching Git for a small pack store', async () => {
    const target = createLocalRepoRefMaintenanceTarget({ key: 'k', repoPath })
    const outcome = await target.repackPacks?.(new AbortController().signal, span, () => true)
    expect(outcome).toBe('below_threshold')
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('skips the index phase without launching Git for a small pack store', async () => {
    const outcome = await maintainRepoPackIndex({
      repoPath,
      commonDir,
      signal: new AbortController().signal,
      span,
      canWrite: () => true
    })
    expect(outcome).toBe('below_threshold')
    expect(gitExecFileAsync).not.toHaveBeenCalled()
  })

  it('still runs the index probes for a forced promisor MIDX repair', async () => {
    await maintainRepoPackIndex({
      repoPath,
      commonDir,
      signal: new AbortController().signal,
      span,
      canWrite: () => true,
      forceRepair: true
    })
    expect(gitExecFileAsync).toHaveBeenCalled()
  })
})
