import { expect, it } from 'vitest'
import { parseWindowsDriveMountInfoWithNested } from './wsl-guest-drive-mountinfo'

const drive = (id: number, parent: number, mountPoint: string): string =>
  `${id} ${parent} 0:30 / ${mountPoint} rw - 9p C:\\134 rw,aname=drvfs;path=C:\\;uid=1000`
const disk = (id: number, parent: number, mountPoint: string): string =>
  `${id} ${parent} 8:16 / ${mountPoint} rw - ext4 /dev/sdb rw`

// A live worktree on a mount missing here is taken for deleted when its project converts.
it('keeps only the drive mounts, and mounts inside them, that a path can still reach', () => {
  const mounts = parseWindowsDriveMountInfoWithNested(
    [
      disk(60, 1, '/'),
      drive(80, 60, '/mnt/c'),
      disk(90, 80, '/mnt/c/before-remount'),
      drive(100, 80, '/mnt/c'),
      disk(110, 100, '/mnt/c/nested'),
      disk(120, 110, '/mnt/c/nested/inner\u00a0folder'),
      disk(130, 100, '/mnt/c/nested-sibling'),
      drive(140, 60, '/srv/data/c'),
      disk(150, 140, '/srv/data/c/inner'),
      disk(160, 60, '/srv/data'),
      disk(170, 60, '/mnt/cc')
    ].join('\n')
  )
  expect(mounts).toEqual([
    { mountPoint: '/mnt/c', windowsRoot: 'C:\\' },
    { mountPoint: '/mnt/c/nested', windowsRoot: null },
    { mountPoint: '/mnt/c/nested/inner\u00a0folder', windowsRoot: null },
    { mountPoint: '/mnt/c/nested-sibling', windowsRoot: null }
  ])
})
