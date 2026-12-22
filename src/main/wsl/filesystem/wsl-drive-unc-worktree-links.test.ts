import { describe, expect, it } from 'vitest'
import { planWslDriveUncWorktreeLinks } from './wsl-drive-unc-worktree-links'

describe("planning D1c's WSL Git worktree links", () => {
  it('takes over live drive worktrees, leaves gone ones alone, and refuses the rest', async () => {
    const plan = await planWslDriveUncWorktreeLinks(
      {
        runWindowsGit: async () => '.git',
        readWorktreeRecords: async () => [
          { entry: 'C:\\src\\app\\.git\\worktrees\\wt', link: '/mnt/c/src/wt/.git' },
          { entry: 'C:\\src\\app\\.git\\worktrees\\gone', link: '/mnt/c/src/gone/.git' },
          { entry: 'C:\\src\\app\\.git\\worktrees\\usb', link: '/mnt/e/usb/.git' },
          { entry: 'C:\\src\\app\\.git\\worktrees\\home', link: '/home/me/wt/.git' }
        ],
        checkFolder: async (path) =>
          path === 'C:\\src\\wt'
            ? { state: 'present', link: '/mnt/c/src/app/.git/worktrees/wt' }
            : { state: 'missing' },
        driveRootExists: async (path) => path.startsWith('C:')
      },
      'C:\\src\\app'
    )
    expect(plan.blocked).toEqual([
      { path: '/mnt/e/usb', reason: 'unreadable' },
      { path: '/home/me/wt', reason: 'out-of-reach' }
    ])
    expect(plan.links.map(({ record, worktree }) => [record.to, worktree?.to])).toEqual([
      ['C:/src/wt/.git', '../app/.git/worktrees/wt']
    ])
  })

  it('never plans a record reached through a distro share', async () => {
    const plan = await planWslDriveUncWorktreeLinks(
      {
        runWindowsGit: async () => '\\\\wsl.localhost\\Ubuntu\\home\\me\\app\\.git',
        readWorktreeRecords: async () => {
          throw new Error('read the share')
        }
      },
      'C:\\src\\app'
    )
    expect(plan.links).toEqual([])
    expect(plan.blocked[0]?.reason).toBe('out-of-reach')
  })
})
