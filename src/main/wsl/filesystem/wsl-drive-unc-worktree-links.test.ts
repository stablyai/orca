import { describe, expect, it } from 'vitest'
import { planWslDriveUncWorktreeLinks } from './wsl-drive-unc-worktree-links'
import { parseWindowsDriveMountInfoWithNested } from './wsl-guest-drive-mountinfo'

describe("planning the drive-path conversion's WSL Git worktree links", () => {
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

  it('refuses a worktree missing from Windows that the distro keeps on another mount', async () => {
    const mounts = parseWindowsDriveMountInfoWithNested(
      [
        '80 60 0:30 / /mnt/c rw,noatime - 9p C:\\134 rw,aname=drvfs;path=C:\\;uid=1000',
        '90 80 8:16 / /mnt/c/other rw,relatime - ext4 /dev/sdb rw'
      ].join('\n')
    )
    const plan = await planWslDriveUncWorktreeLinks(
      {
        runWindowsGit: async () => '.git',
        readWorktreeRecords: async () => [
          { entry: 'C:\\src\\app\\.git\\worktrees\\live', link: '/mnt/c/other/wt/.git' },
          { entry: 'C:\\src\\app\\.git\\worktrees\\gone', link: '/mnt/c/others/topic:one/.git' }
        ],
        checkFolder: async () => ({ state: 'missing' }),
        driveRootExists: async () => true
      },
      'C:\\src\\app',
      mounts
    )
    expect(plan).toEqual({
      links: [],
      blocked: [{ path: '/mnt/c/other/wt', reason: 'out-of-reach' }]
    })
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
