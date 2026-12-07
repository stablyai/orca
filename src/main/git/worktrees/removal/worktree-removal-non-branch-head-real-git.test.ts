// Real Git: a worktree whose HEAD is on a ref outside refs/heads has no branch to clean up.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { removeWorktree } from './worktree-removal'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''
let worktreePath = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-non-branch-head-')))
  repoPath = join(scratchDir, 'repo')
  worktreePath = join(scratchDir, 'other-ref-worktree')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await git(['config', 'gc.auto', '0'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['update-ref', 'refs/custom/head', 'HEAD'], repoPath)
  await git(['worktree', 'add', '-q', '--detach', worktreePath], repoPath)
  await git(['symbolic-ref', 'HEAD', 'refs/custom/head'], worktreePath)
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('a worktree whose HEAD is on a ref outside refs/heads', () => {
  it('is listed without a branch and removed without any branch cleanup', async () => {
    const listed = (await listWorktreesStrict(repoPath)).find(
      (worktree) => !worktree.isMainWorktree
    )
    expect(listed?.branch).toBe('')

    const result = await removeWorktree(repoPath, worktreePath, true)

    expect(result.preservedBranch).toBeUndefined()
    expect(existsSync(worktreePath)).toBe(false)
    expect(await git(['rev-parse', '--verify', 'refs/custom/head'], repoPath)).toBe(
      await git(['rev-parse', 'HEAD'], repoPath)
    )
  })

  it('still treats a local branch spelled like that ref as a branch', async () => {
    // Git stores a branch named refs/custom/head as refs/heads/refs/custom/head.
    const branchPath = join(scratchDir, 'same-spelling-branch')
    await git(['branch', 'refs/custom/head'], repoPath)
    await git(['worktree', 'add', '-q', branchPath, 'refs/custom/head'], repoPath)
    const listed = (await listWorktreesStrict(repoPath)).find(
      (worktree) => worktree.path === branchPath
    )
    expect(listed?.branch).toBe('refs/heads/refs/custom/head')

    const result = await removeWorktree(repoPath, branchPath, true)

    expect(result.preservedBranch).toBeUndefined()
    expect(existsSync(branchPath)).toBe(false)
    // The merged branch is cleaned up as usual; the non-branch ref is untouched.
    expect(
      await git(['for-each-ref', '--format=%(refname)', 'refs/heads/refs/custom/head'], repoPath)
    ).toBe('')
    expect(await git(['rev-parse', '--verify', 'refs/custom/head'], repoPath)).toBe(
      await git(['rev-parse', 'HEAD'], repoPath)
    )
  })
})
