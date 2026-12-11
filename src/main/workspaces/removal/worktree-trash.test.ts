import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as AsarTransparentFs from '../../filesystem/asar-transparent-fs'

type RmOverride = (
  actualRm: (path: string, options?: Parameters<typeof rm>[1]) => Promise<void>,
  path: string,
  options?: Parameters<typeof rm>[1]
) => Promise<void>

const { rmOverride } = vi.hoisted((): { rmOverride: { current: RmOverride | null } } => ({
  rmOverride: { current: null }
}))

vi.mock('../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof AsarTransparentFs>()
  return {
    ...actual,
    rm: (path: string, options?: Parameters<typeof rm>[1]) =>
      rmOverride.current ? rmOverride.current(actual.rm, path, options) : actual.rm(path, options)
  }
})

import type { Repo } from '../../../shared/repository/repo-types'
import {
  collectWorktreeTrashSweepRoots,
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from './worktree-trash'

function makeLocalRepo(repoPath: string, overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

describe('worktree-trash legacy sweep roots', () => {
  let scratchDir: string

  beforeEach(async () => {
    scratchDir = await mkdtemp(join(tmpdir(), 'orca-worktree-trash-'))
  })

  afterEach(async () => {
    rmOverride.current = null
    await rm(scratchDir, { recursive: true, force: true })
  })

  it('never follows a symlinked repo-name folder into another tree', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(
      externalTree,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    const externalFile = join(externalTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(workspaceRoot, { recursive: true })
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'do not delete\n')

    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(externalTree, join(workspaceRoot, 'app'), symlinkType)

    const repo = makeLocalRepo(repoPath)
    for (const nestWorkspaces of [true, false]) {
      const roots = await collectWorktreeTrashSweepRoots([repo], {
        workspaceDir: workspaceRoot,
        nestWorkspaces
      })
      expect(roots.map((root) => root.path)).toEqual([workspaceRoot])

      const result = await sweepStaleWorktreeTrash(roots)
      expect(result.removed).toBe(0)
      expect(existsSync(externalFile)).toBe(true)
    }
  })

  it('skips deletion when an admitted repo root is swapped for a symlink between collection and sweep', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(
      externalTree,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    const externalFile = join(externalTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedRepoRoot, { recursive: true })
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'do not delete\n')

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots.map((root) => root.path)).toEqual([workspaceRoot, nestedRepoRoot])

    // Swap the previously real repo root for a symlink/junction before the sweep runs.
    await rm(nestedRepoRoot, { recursive: true, force: true })
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(externalTree, nestedRepoRoot, symlinkType)

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(externalFile)).toBe(true)
  })

  it('skips deletion when an admitted repo root is replaced by a different directory between collection and sweep', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    const replacementTrashEntry = join(
      nestedRepoRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-feedface'
    )
    const replacementFile = join(replacementTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedRepoRoot, { recursive: true })

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots.map((root) => root.path)).toEqual([workspaceRoot, nestedRepoRoot])

    // Replace the admitted directory with a brand-new directory (new inode) before sweep.
    const movedAside = join(scratchDir, 'app-original')
    await rename(nestedRepoRoot, movedAside)
    await mkdir(replacementTrashEntry, { recursive: true })
    await writeFile(replacementFile, 'new directory content\n')

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(replacementFile)).toBe(true)
  })

  it('keeps pinned directory identity enforced across ASCII and Unicode case aliases on case-insensitive filesystems', async () => {
    for (const [repoName, onDiskName] of [
      ['app', 'App'],
      ['\u017fta', 'sta'],
      ['\u00df', '\u1e9e']
    ]) {
      const workspaceRoot = join(scratchDir, `workspaces-${onDiskName}`)
      const repoPath = join(scratchDir, 'repos', repoName)
      const onDiskRepoRoot = join(workspaceRoot, onDiskName)
      const replacementTrashEntry = join(
        onDiskRepoRoot,
        WORKTREE_TRASH_DIR_NAME,
        'wt-1700000000000-faceb00c'
      )
      const replacementFile = join(replacementTrashEntry, 'keep.txt')

      await mkdir(repoPath, { recursive: true })
      await mkdir(onDiskRepoRoot, { recursive: true })

      const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
        workspaceDir: workspaceRoot,
        nestWorkspaces: true
      })
      if (roots.length < 2) {
        // Filesystem does not alias this spelling pair.
        continue
      }

      const movedAside = join(scratchDir, `${onDiskName}-original`)
      await rename(onDiskRepoRoot, movedAside)
      await mkdir(replacementTrashEntry, { recursive: true })
      await writeFile(replacementFile, 'replacement under case alias\n')

      const result = await sweepStaleWorktreeTrash(roots)
      expect(result.removed).toBe(0)
      expect(existsSync(replacementFile)).toBe(true)
    }
  })

  it('never follows a symlinked workspaceDir even with a trailing slash', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(
      externalTree,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    const externalFile = join(externalTrashEntry, 'keep.txt')
    const linkedWorkspaceDir = join(scratchDir, 'workspaces-link')

    await mkdir(repoPath, { recursive: true })
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'do not delete\n')

    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(externalTree, linkedWorkspaceDir, symlinkType)

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: `${linkedWorkspaceDir}/`,
      nestWorkspaces: true
    })
    expect(roots).toEqual([])

    const directResult = await sweepStaleWorktreeTrash([`${linkedWorkspaceDir}/`])
    expect(directResult.removed).toBe(0)
    expect(existsSync(externalFile)).toBe(true)
  })

  it('rejects conflicting collected identities across filesystem case aliases', async () => {
    const repoA = makeLocalRepo(join(scratchDir, 'repos', 'app-a'), { id: 'repo-a' })
    const repoB = makeLocalRepo(join(scratchDir, 'repos', 'app-b'), { id: 'repo-b' })
    const rootUpper = join(scratchDir, 'Workspaces')
    const rootLower = join(scratchDir, 'workspaces')
    await mkdir(rootUpper, { recursive: true })

    const firstRoots = await collectWorktreeTrashSweepRoots([repoA], {
      workspaceDir: rootUpper,
      nestWorkspaces: false
    })
    const probeLower = await collectWorktreeTrashSweepRoots([repoB], {
      workspaceDir: rootLower,
      nestWorkspaces: false
    })
    if (probeLower.length === 0) {
      // Case-sensitive filesystem: `Workspaces` and `workspaces` are distinct.
      return
    }

    await rename(rootUpper, join(scratchDir, 'Workspaces-original'))
    const replacementTrashEntry = join(
      rootUpper,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-abcd1234'
    )
    const replacementFile = join(replacementTrashEntry, 'keep.txt')
    await mkdir(replacementTrashEntry, { recursive: true })
    await writeFile(replacementFile, 'replacement root content\n')

    const secondRoots = await collectWorktreeTrashSweepRoots([repoB], {
      workspaceDir: rootLower,
      nestWorkspaces: false
    })

    const result = await sweepStaleWorktreeTrash([...firstRoots, ...secondRoots])
    expect(result.removed).toBe(0)
    expect(existsSync(replacementFile)).toBe(true)
  })

  it('re-verifies the directory chain before retrying a transient Windows lock error', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    const trashEntryName = 'wt-1700000000000-deadbeef'
    const nestedTrashEntry = join(nestedRepoRoot, WORKTREE_TRASH_DIR_NAME, trashEntryName)
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(externalTree, WORKTREE_TRASH_DIR_NAME, trashEntryName)
    const externalFile = join(externalTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedTrashEntry, { recursive: true })
    await writeFile(join(nestedTrashEntry, 'stale.txt'), 'stale\n')
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'must survive retry\n')

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })

    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    let rmCalls = 0
    const symlinkType = originalPlatform?.value === 'win32' ? 'junction' : 'dir'
    rmOverride.current = async (actualRm, targetPath, options) => {
      rmCalls += 1
      if (rmCalls === 1) {
        await rename(nestedRepoRoot, join(scratchDir, 'app-swapped-out'))
        await symlink(externalTree, nestedRepoRoot, symlinkType)
        throw Object.assign(new Error('resource busy'), { code: 'EBUSY' })
      }
      await actualRm(targetPath, options)
    }

    try {
      const result = await sweepStaleWorktreeTrash(roots)
      expect(rmCalls).toBe(1)
      expect(result.removed).toBe(0)
      expect(existsSync(externalFile)).toBe(true)
    } finally {
      rmOverride.current = null
      if (originalPlatform) {
        Object.defineProperty(process, 'platform', originalPlatform)
      }
    }
  })

  it('never admits a local root for a runtime-owned repo without a connectionId', async () => {
    const workspaceRoot = join(scratchDir, 'workspaces')
    const localTrashEntry = join(
      workspaceRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-01234567'
    )
    const localFile = join(localTrashEntry, 'keep.txt')

    await mkdir(localTrashEntry, { recursive: true })
    await writeFile(localFile, 'must stay untouched\n')

    const runtimeRepo = makeLocalRepo('/remote/app', {
      executionHostId: 'runtime:other'
    })
    const roots = await collectWorktreeTrashSweepRoots([runtimeRepo], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots).toEqual([])

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(localFile)).toBe(true)
  })

  it('sweeps legacy trash beside nested worktrees past the scan cap and preserves trash-shaped files inside them', async () => {
    const repoPath = join(scratchDir, 'repos', 'zz-app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'zz-app')
    const nestedTrashEntry = join(
      nestedRepoRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-cafebabe'
    )
    const liveWorktreeEntry = join(
      nestedRepoRoot,
      'feature-1',
      '.orca-worktree-trash',
      'wt-1700000000001-deadbeef'
    )
    const liveWorktreeFile = join(liveWorktreeEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await Promise.all(
      Array.from({ length: 205 }, (_, i) =>
        mkdir(join(workspaceRoot, `a${String(i).padStart(3, '0')}`), { recursive: true })
      )
    )
    await mkdir(nestedTrashEntry, { recursive: true })
    await writeFile(join(nestedTrashEntry, 'stale.txt'), 'stale\n')
    await mkdir(liveWorktreeEntry, { recursive: true })
    await writeFile(liveWorktreeFile, 'live\n')

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })

    const result = await sweepStaleWorktreeTrash(roots)
    expect(existsSync(liveWorktreeFile)).toBe(true)
    expect(result.removed).toBe(1)
    expect(existsSync(nestedTrashEntry)).toBe(false)
  })

  it.each(['app', 'App'])(
    'preserves nested worktree contents when another repo uses %s as its workspace base',
    async (baseName) => {
      const workspaceRoot = join(scratchDir, 'workspaces')
      const sharedRoot = join(workspaceRoot, 'app')
      const otherBase = join(workspaceRoot, baseName)
      const liveEntry = join(
        sharedRoot,
        'feature',
        '.orca-worktree-trash',
        'wt-1700000000000-deadbeef'
      )
      const legacyEntry = join(
        sharedRoot,
        'other',
        '.orca-worktree-trash',
        'wt-1700000000001-cafebabe'
      )
      const liveFile = join(liveEntry, 'keep.txt')

      await mkdir(liveEntry, { recursive: true })
      await writeFile(liveFile, 'live\n')
      if (!existsSync(otherBase)) {
        // This spelling aliases the repo container only on case-insensitive filesystems.
        return
      }
      await mkdir(legacyEntry, { recursive: true })

      const roots = await collectWorktreeTrashSweepRoots(
        [
          makeLocalRepo(join(scratchDir, 'repos', 'other'), {
            id: 'other',
            worktreeBasePath: otherBase
          }),
          makeLocalRepo(join(scratchDir, 'repos', 'app'))
        ],
        { workspaceDir: workspaceRoot, nestWorkspaces: true }
      )

      const result = await sweepStaleWorktreeTrash(roots)
      expect(existsSync(liveFile)).toBe(true)
      expect(result.removed).toBe(1)
      expect(existsSync(legacyEntry)).toBe(false)
    }
  )

  it('does not add a repo-name root when nestWorkspaces is off or when the repo folder is missing', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    await mkdir(nestedRepoRoot, { recursive: true })

    const offRoots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: false
    })
    expect(offRoots.map((root) => root.path)).toEqual([workspaceRoot])

    await rm(nestedRepoRoot, { recursive: true, force: true })
    const missingRoots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(missingRoots.map((root) => root.path)).toEqual([workspaceRoot])
  })
})
