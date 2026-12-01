import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DeadlineModule from './file-check-deadline'
import type * as GitDirStateModule from './git-dir-branch-state'
import { localBaseBranchGit } from './worktree-base-refresh'

// The post-write sweep's file reads, held while `stall` is set.
const sweep = vi.hoisted(() => {
  const state: { stall: boolean; started: number; release: (() => void)[] } = {
    stall: false,
    started: 0,
    release: []
  }
  return state
})
vi.mock('./git-dir-branch-state', async (importOriginal) => {
  const actual = await importOriginal<typeof GitDirStateModule>()
  return {
    ...actual,
    readGitDirState: (...args: Parameters<typeof actual.readGitDirState>) => {
      if (!sweep.stall) {
        return actual.readGitDirState(...args)
      }
      return new Promise<never>((_resolve, reject) => {
        sweep.release.push(() => reject(new Error('released')))
      })
    }
  }
})
// Only the sweep's deadline is shortened, and its starts counted; the repository lookup keeps the real one.
vi.mock('./file-check-deadline', async (importOriginal) => {
  const actual = await importOriginal<typeof DeadlineModule>()
  return {
    ...actual,
    checkWithDeadline: ((key, timeoutMs, fallback, check) => {
      if (!key.startsWith('after-write\0')) {
        return actual.checkWithDeadline(key, timeoutMs, fallback, check)
      }
      return actual.checkWithDeadline(key, 200, fallback, (stop, signal) => {
        sweep.started += 1
        return check(stop, signal)
      })
    }) as typeof actual.checkWithDeadline
  }
})

const roots: string[] = []

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-after-write-probe-')))
  roots.push(root)
  await writeFile(join(root, 'empty-gitconfig'), '')
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty-gitconfig'))
})

afterEach(async () => {
  sweep.stall = false
  sweep.release.splice(0).forEach((release) => release())
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('shares a stalled post-write probe across the linked checkouts of one repository', async () => {
  const root = roots[0]
  const repoPath = join(root, 'repo')
  const linkedPath = join(root, 'linked')
  const git = (args: string[], cwd = repoPath) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' })
  git(['init', '--quiet', repoPath], root)
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test User'])
  git(['commit', '--quiet', '--allow-empty', '-m', 'one'])
  git(['branch', 'main-copy'])
  git(['worktree', 'add', '--quiet', linkedPath, 'main-copy'])

  sweep.stall = true
  const fromPrimary = await localBaseBranchGit({}).readBranchUseAfterWrite(
    repoPath,
    'refs/heads/main'
  )
  const fromLinked = await localBaseBranchGit({}).readBranchUseAfterWrite(
    linkedPath,
    'refs/heads/main'
  )

  // "Could not tell" from both, and the second checkout never started a sweep behind the stalled one.
  expect(fromPrimary).toBeUndefined()
  expect(fromLinked).toBeUndefined()
  expect(sweep.started).toBe(1)
})
