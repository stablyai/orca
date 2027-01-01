import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { askDistroFolder, linuxPathOf, windowsDrivePathOf } from './wsl-drive-unc-mounts'
import { parseWindowsDriveMountInfoWithNested } from './wsl-guest-drive-mountinfo'

vi.mock('../discovery/wsl-background-distro-gate', () => ({
  readWslDistroRunningState: async () => 'running'
}))
vi.mock('@orca/process-host', async (importOriginal) => {
  const real = await importOriginal<typeof ProcessHost>()
  // This computer's shell stands in for the distro's.
  const runProcess: typeof real.runProcess = ({ args = [] }) =>
    real.runProcess({ program: 'sh', args: args.slice(args.indexOf('-c')), timeoutMs: 5_000 })
  return { ...real, runProcess }
})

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

// Read wrongly, Repair rewrites the link of another folder, or a moved terminal starts in one.
it.each([
  ['/', '/c', '/d'],
  ['/mnt', '/mnt/c', '/mnt/d'],
  ['/win', '/win/c', '/win/d']
])('names drive paths by the root the distro reports: %s', (_root, c, d) => {
  const mounts = [
    { mountPoint: c, windowsRoot: 'C:\\' },
    { mountPoint: `${c}/data`, windowsRoot: null }
  ]
  expect(windowsDrivePathOf(`${c}/src/wt`, mounts)).toBe('C:\\src\\wt')
  expect(windowsDrivePathOf(`${c}/data/wt`, mounts)).toBeNull()
  // Plugged in after the distro started.
  expect(windowsDrivePathOf(`${d}/wt`, mounts)).toBe('D:\\wt')
  expect(windowsDrivePathOf(`${d.toUpperCase()}/wt`, mounts)).toBeNull()
  expect(windowsDrivePathOf('/other/c/src/wt', mounts)).toBeNull()
  expect(windowsDrivePathOf('/home/me/wt', mounts)).toBeNull()
  expect(linuxPathOf('C:\\src\\wt', mounts)).toBe(`${c}/src/wt`)
  expect(linuxPathOf('D:\\wt', mounts)).toBe(`${d}/wt`)
  expect(linuxPathOf('C:\\data\\wt', mounts)).toBeNull()
})

// Taken for missing, the folder's record would be pointed at an old copy on the drive.
it.skipIf(process.platform === 'win32')(
  'calls a folder missing only when that is sure',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-distro-folder-')))
    try {
      symlinkSync(join(root, 'loop'), join(root, 'loop'))
      const ask = (path: string) => askDistroFolder('Ubuntu', join(root, path), 'D:\\wt', [])
      expect(await ask('')).toBe('own')
      expect(await ask('loop/wt')).toBe('unknown')
      expect(await ask("it's gone/wt")).toBe('not-own')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
