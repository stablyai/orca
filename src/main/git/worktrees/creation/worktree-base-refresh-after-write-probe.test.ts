import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GitDirStateModule from './git-dir-branch-state'
import { localBaseBranchGit, PRE_WRITE_CHECK_TIMEOUT_MS } from './worktree-base-refresh'

// The post-write sweep's file reads, held while `stall` is set; `started` counts sweeps reaching them.
const sweep = vi.hoisted(() => {
  const state: {
    stall: boolean
    started: number
    entered: (() => void)[]
    release: (() => void)[]
  } = { stall: false, started: 0, entered: [], release: [] }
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
      sweep.started += 1
      sweep.entered.splice(0).forEach((entered) => entered())
      return new Promise<never>((_resolve, reject) => {
        sweep.release.push(() => reject(new Error('released')))
      })
    }
  }
})

/** Resolves when the next sweep reaches the held file reads. */
function nextSweepEntry(): Promise<void> {
  return new Promise((resolve) => sweep.entered.push(resolve))
}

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
  vi.useRealTimers()
  sweep.stall = false
  sweep.started = 0
  sweep.entered.length = 0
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
  // Only the deadline clocks are faked: real Git children arm timers only for their own timeouts.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  sweep.stall = true

  const primaryEntered = nextSweepEntry()
  const fromPrimary = localBaseBranchGit({}).readBranchUseAfterWrite(repoPath, 'refs/heads/main')
  await primaryEntered
  // The deadline expires inside the held sweep, never before it.
  await vi.advanceTimersByTimeAsync(PRE_WRITE_CHECK_TIMEOUT_MS)
  expect(await fromPrimary).toBeUndefined()
  expect(sweep.started).toBe(1)

  const secondEntered = nextSweepEntry()
  const fromLinked = localBaseBranchGit({}).readBranchUseAfterWrite(linkedPath, 'refs/heads/main')
  await Promise.race([fromLinked, secondEntered])

  // The linked checkout answers "could not tell" at once, with no second sweep behind the stall.
  expect(sweep.started).toBe(1)
  expect(await fromLinked).toBeUndefined()
})
