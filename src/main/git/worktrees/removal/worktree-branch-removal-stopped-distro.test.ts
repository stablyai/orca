import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import type * as WorktreeRecords from '../catalog/worktree-list-from-records'
import { deleteBranchAfterWorktreeRemoval, forceDeleteLocalBranch } from './worktree-branch-removal'

const distro = vi.hoisted(() => ({ running: false }))
const inDistro = (path: string): boolean => path.includes('/distro/')

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslGate>()),
  blockedWslDistroForPath: async (path: string) =>
    inDistro(path) && !distro.running ? { distro: 'Ubuntu', state: 'stopped' } : null,
  wslDistroForPath: (path: string) => (inDistro(path) ? 'Ubuntu' : null),
  wslGitDistroForPath: () => null
}))
vi.mock('../../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false,
  readWslDistroRegistrationsShared: async () => null
}))
// Real Git can't start under a faked platform, so only the distro question sees Windows.
vi.mock('../catalog/worktree-list-from-records', async (importOriginal) => {
  const original = await importOriginal<typeof WorktreeRecords>()
  return {
    ...original,
    distroWorktreeWorkMayStart: async (repoPath: string, wslDistro?: string) => {
      vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
      try {
        return await original.distroWorktreeWorkMayStart(repoPath, wslDistro)
      } finally {
        vi.unstubAllGlobals()
      }
    }
  }
})

let root = ''
let repo = ''
let head = ''

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

beforeEach(() => {
  distro.running = false
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-branch-stopped-distro-')))
  repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'removal@example.invalid')
  git(repo, 'config', 'user.name', 'Branch Removal')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'seed')
  head = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'branch', 'topic')
  git(repo, 'branch', 'unused')
  // Git's record of this worktree names `alias`; only Git's listing says it is `topic`.
  git(repo, 'symbolic-ref', 'refs/heads/alias', 'refs/heads/topic')
  const checkout = join(root, 'distro/checkout')
  git(repo, 'worktree', 'add', '-q', '--detach', checkout)
  git(checkout, 'symbolic-ref', 'HEAD', 'refs/heads/alias')
  vi.stubEnv('GIT_TRACE', join(root, 'trace'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

const gitListedWorktrees = (): boolean =>
  existsSync(join(root, 'trace')) &&
  readFileSync(join(root, 'trace'), 'utf8').includes('worktree list')

it.each([false, true])(
  "keeps the branch a distro's worktree has checked out (distro running: %s)",
  async (running) => {
    distro.running = running
    expect(await deleteBranchAfterWorktreeRemoval(repo, 'topic', head, {})).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'checked-out'
    })
    await expect(forceDeleteLocalBranch(repo, 'topic', head)).rejects.toThrow('checked out')
    expect(git(repo, 'rev-parse', 'refs/heads/topic')).toBe(head)
    expect(gitListedWorktrees()).toBe(running)
  }
)

it('still deletes a branch no worktree uses while the distro is stopped', async () => {
  await forceDeleteLocalBranch(repo, 'unused', head)
  expect(git(repo, 'branch', '--list', 'unused')).toBe('')
})
