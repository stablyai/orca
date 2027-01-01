import { realpath } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import { lastKnownWslMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { resolveSelectedCheckoutCanonicalPath } from './project-realpath-identity'
import { listRegisteredWorktreeCatalog } from './worktree-catalog-scan-availability'

vi.mock('node:fs/promises', { spy: true })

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
  expect(await listRegisteredWorktreeCatalog('C:\\repo')).toEqual([
    rows[0],
    { ...rows[1], checkoutId: expect.any(String) }
  ])
  expect(gitCommands).not.toContain('worktree')
})

it('skips realpath on WSL UNC and mapped-drive repos for canonical checkout path', async () => {
  vi.mocked(realpath).mockClear()
  const rows: Pick<GitWorktreeInfo, 'path'>[] = [{ path: 'C:\\other-worktree' }]
  lastKnownWslMappedDrives.set('Z', { share: '\\\\wsl.localhost\\Ubuntu\\home', at: 0 })
  try {
    expect(
      await resolveSelectedCheckoutCanonicalPath(
        { path: '//wsl.localhost/Ubuntu/home/me/repo' },
        rows
      )
    ).toBeUndefined()
    expect(
      await resolveSelectedCheckoutCanonicalPath({ path: 'Z:\\home\\me\\repo' }, rows)
    ).toBeUndefined()
    expect(realpath).not.toHaveBeenCalled()
  } finally {
    lastKnownWslMappedDrives.delete('Z')
  }
})
