import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as AsarTransparentFs from '../../filesystem/asar-transparent-fs'
import type { Repo } from '../../../shared/repository/repo-types'

const { lstatCounter } = vi.hoisted(() => ({
  lstatCounter: { count: 0 }
}))

vi.mock('../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof AsarTransparentFs>()
  return {
    ...actual,
    lstatBigInt: (targetPath: string) => {
      lstatCounter.count += 1
      return actual.lstatBigInt(targetPath)
    }
  }
})

import {
  collectWorktreeTrashSweepRoots,
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from './worktree-trash'

function makeLocalRepo(index: number, repoPath: string): Repo {
  return {
    id: `repo-${index}`,
    path: repoPath,
    displayName: `app-${index}`,
    badgeColor: '#000000',
    addedAt: 1
  }
}

describe('worktree-trash legacy sweep linear scaling contract', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  async function measureLstatsForRepoCount(
    repoCount: number,
    withLegacyTrash: boolean
  ): Promise<number> {
    const scratchDir = await mkdtemp(join(tmpdir(), 'orca-worktree-trash-perf-'))
    createdDirs.push(scratchDir)
    const workspaceRoot = join(scratchDir, 'workspaces')
    await mkdir(workspaceRoot, { recursive: true })
    const repos: Repo[] = []
    await Promise.all(
      Array.from({ length: repoCount }, async (_, i) => {
        const name = `repo-${String(i).padStart(3, '0')}`
        const repoPath = join(scratchDir, 'repos', name)
        repos.push(makeLocalRepo(i, repoPath))
        const target = withLegacyTrash
          ? join(
              workspaceRoot,
              name,
              WORKTREE_TRASH_DIR_NAME,
              `wt-1700000000000-${String(i).padStart(8, '0')}`
            )
          : join(workspaceRoot, name)
        await mkdir(target, { recursive: true })
      })
    )

    lstatCounter.count = 0
    const roots = await collectWorktreeTrashSweepRoots(repos, {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    await sweepStaleWorktreeTrash(roots)
    return lstatCounter.count
  }

  it('scales lstatBigInt probes linearly from 12 to 120 nested repos when no legacy trash exists', async () => {
    const probes12 = await measureLstatsForRepoCount(12, false)
    const probes120 = await measureLstatsForRepoCount(120, false)

    expect(probes12).toBeGreaterThan(0)
    // Linear O(R) bound: 10x repos must stay within ~12x probes (quadratic would exceed 50x).
    expect(probes120).toBeLessThanOrEqual(probes12 * 12)
  })

  it('scales lstatBigInt probes linearly from 12 to 120 nested repos when legacy trash exists in every repo', async () => {
    const probes12 = await measureLstatsForRepoCount(12, true)
    const probes120 = await measureLstatsForRepoCount(120, true)

    expect(probes12).toBeGreaterThan(0)
    expect(probes120).toBeLessThanOrEqual(probes12 * 12)
  })
})
