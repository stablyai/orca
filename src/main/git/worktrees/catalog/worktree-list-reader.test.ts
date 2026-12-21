import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listRegisteredWorktreeCatalog } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { inspectGitRepoForRegistrationAsync } from '../../repositories/discovery/repo-detection'
import { git, initSeparatedDotGitRepo } from './core-worktree-repo.test-fixture'
import { readWorktreeList } from './worktree-list-reader'
import { areWorktreePathsEqual } from './worktree-path-comparison'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('core.worktree with separated gitdir (#30726)', () => {
  it('normalizes the main worktree path to the configured working tree instead of the metadata parent', async () => {
    const vault = initSeparatedDotGitRepo(makeTempDir('orca-core-worktree-'))

    const worktrees = await readWorktreeList(vault)
    const main = worktrees.find((wt) => wt.isMainWorktree)
    expect(main).toBeDefined()
    expect(areWorktreePathsEqual(main!.path, vault)).toBe(true)

    const catalog = await listRegisteredWorktreeCatalog(vault)
    expect(catalog.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, vault))).toBe(
      true
    )
  })

  it('keeps linked worktrees separate and resolves mainRepoPath to core.worktree', async () => {
    const root = makeTempDir('orca-core-worktree-')
    const vault = initSeparatedDotGitRepo(root)
    const linked = join(root, 'linked')
    git(vault, ['worktree', 'add', '-b', 'wt-branch', linked])

    const fromMain = await readWorktreeList(vault)
    expect(fromMain.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, vault))).toBe(
      true
    )
    expect(
      fromMain.some((wt) => !wt.isMainWorktree && areWorktreePathsEqual(wt.path, linked))
    ).toBe(true)

    const fromLinked = await readWorktreeList(linked)
    expect(
      fromLinked.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, linked))
    ).toBe(false)

    const info = await inspectGitRepoForRegistrationAsync(linked)
    expect(info.isRepo).toBe(true)
    expect(areWorktreePathsEqual(info.rootPath, linked)).toBe(true)
    expect(info.mainRepoPath).not.toBeNull()
    expect(areWorktreePathsEqual(info.mainRepoPath!, vault)).toBe(true)
  })
})
