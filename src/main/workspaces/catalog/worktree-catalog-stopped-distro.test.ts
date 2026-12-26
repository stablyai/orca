import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import { listRegisteredWorktreeCatalog } from './worktree-catalog-scan-availability'

const { fromRecords, gitCommands } = vi.hoisted(() => {
  const gitCommands: string[] = []
  return { fromRecords: vi.fn<() => Promise<GitWorktreeInfo[] | null>>(), gitCommands }
})
vi.mock('../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  listWorktreesFromRecordsWhileDistroStopped: fromRecords
}))
vi.mock('../../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: async (args: string[]) => {
    gitCommands.push(args[0])
    return { stdout: '', stderr: '' }
  }
}))

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it('lists a Windows project from its records instead of asking Git to look into a stopped distro', async () => {
  const row = { head: 'a'.repeat(40), isBare: false }
  const rows: GitWorktreeInfo[] = [
    { ...row, path: 'C:\\repo', branch: 'refs/heads/main', isMainWorktree: true },
    {
      ...row,
      path: '//wsl.localhost/Ubuntu/home/me/topic',
      branch: 'refs/heads/topic',
      isMainWorktree: false,
      uncheckedInWslDistro: 'Ubuntu'
    }
  ]
  fromRecords.mockResolvedValue(rows)
  expect(await listRegisteredWorktreeCatalog('C:\\repo')).toEqual(rows)
  expect(gitCommands).not.toContain('worktree')
})
