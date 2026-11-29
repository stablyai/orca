import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  withBackgroundWorktreeFsSlot
} from './worktree-background-fs-semaphore'
import {
  MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES,
  readRepoWorktreeAdminFingerprint
} from '../runtime/workspaces/catalog/repo-worktree-admin-fingerprint'
import {
  clearSparseCheckoutStateCache,
  detectSparseCheckoutCached,
  MAX_SPARSE_CHECKOUT_CACHE_ENTRIES
} from '../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import { annotateSparseCheckoutStatus } from '../git/worktrees/catalog/worktree-listing'
import { isRepoSparseCheckoutDisabled } from '../git/worktrees/sparse-checkout/worktree-sparse-state'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearSparseCheckoutStateCache()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('worktree background FS libuv-bound contract', () => {
  it('caps simultaneous background FS slots at BACKGROUND_WORKTREE_FS_CONCURRENCY (2)', async () => {
    let active = 0
    let maxActive = 0
    await Promise.all(
      Array.from({ length: 20 }, () =>
        withBackgroundWorktreeFsSlot(async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await Promise.resolve()
          await Promise.resolve()
          active -= 1
        })
      )
    )
    expect(maxActive).toBeLessThanOrEqual(BACKGROUND_WORKTREE_FS_CONCURRENCY)
    expect(maxActive).toBe(BACKGROUND_WORKTREE_FS_CONCURRENCY)
  })

  it('short-circuits admin fingerprinting to null above MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES', async () => {
    const root = makeTempDir('orca-fp-cap-')
    const repoDir = path.join(root, 'repo')
    const worktreesAdmin = path.join(repoDir, '.git', 'worktrees')
    mkdirSync(worktreesAdmin, { recursive: true })
    writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    for (let i = 0; i <= MAX_ADMIN_FINGERPRINT_LINKED_WORKTREES; i += 1) {
      mkdirSync(path.join(worktreesAdmin, `wt-${i}`))
    }

    const fingerprint = await readRepoWorktreeAdminFingerprint(repoDir)
    expect(fingerprint).toBeNull()
  })

  it('short-circuits annotateSparseCheckoutStatus when repo config disables sparse checkout and retains > 1000 cached worktrees', async () => {
    expect(MAX_SPARSE_CHECKOUT_CACHE_ENTRIES).toBeGreaterThanOrEqual(16_384)

    const root = makeTempDir('orca-sparse-fast-')
    const repoDir = path.join(root, 'repo')
    mkdirSync(path.join(repoDir, '.git', 'worktrees', 'wt-1', 'info'), { recursive: true })
    writeFileSync(
      path.join(repoDir, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 0\n\tbare = false\n'
    )
    expect(await isRepoSparseCheckoutDisabled(repoDir)).toBe(true)

    const worktreeDir = path.join(root, 'wt-1')
    mkdirSync(worktreeDir, { recursive: true })
    writeFileSync(
      path.join(worktreeDir, '.git'),
      `gitdir: ${path.join(repoDir, '.git', 'worktrees', 'wt-1')}\n`
    )
    writeFileSync(path.join(repoDir, '.git', 'worktrees', 'wt-1', 'commondir'), '../..\n')
    writeFileSync(
      path.join(repoDir, '.git', 'worktrees', 'wt-1', 'info', 'sparse-checkout'),
      'a/\n'
    )

    const nonSparse = await annotateSparseCheckoutStatus(repoDir, [
      {
        path: repoDir,
        head: 'aaa',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: worktreeDir,
        head: 'bbb',
        branch: 'refs/heads/feat',
        isBare: false,
        isMainWorktree: false
      }
    ])
    expect(nonSparse.every((wt) => !wt.isSparse)).toBe(true)

    // Enabling extensions.worktreeConfig + worktree sparseCheckout must immediately be detected.
    writeFileSync(
      path.join(repoDir, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n'
    )
    writeFileSync(
      path.join(repoDir, '.git', 'worktrees', 'wt-1', 'config.worktree'),
      '[core]\n\tsparseCheckout = true\n'
    )
    expect(await isRepoSparseCheckoutDisabled(repoDir)).toBe(false)

    const withSparse = await annotateSparseCheckoutStatus(repoDir, [
      {
        path: repoDir,
        head: 'aaa',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: worktreeDir,
        head: 'bbb',
        branch: 'refs/heads/feat',
        isBare: false,
        isMainWorktree: false
      }
    ])
    expect(withSparse[0]?.isSparse).toBeFalsy()
    expect(withSparse[1]?.isSparse).toBe(true)
    expect(await detectSparseCheckoutCached(repoDir, worktreeDir)).toBe(true)
  })
})
