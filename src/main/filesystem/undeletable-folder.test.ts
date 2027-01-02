import { mkdir, mkdtemp, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as processHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import * as transparentFs from './asar-transparent-fs'
import { ensureCheckoutDeletable } from './undeletable-folder'

vi.mock('./asar-transparent-fs', { spy: true })
vi.mock('@orca/process-host', { spy: true })

const platform = process.platform
let scratch = ''

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.mocked(transparentFs.lstat).mockReset()
  vi.mocked(transparentFs.readUtf8File).mockReset()
  vi.mocked(processHost.runProcess).mockReset()
  if (scratch) {
    await removeTree(scratch)
    scratch = ''
  }
})

describe.skipIf(process.platform === 'win32')('ensureCheckoutDeletable', () => {
  it('refuses the delete when the checkout itself cannot be read', async () => {
    const failure = Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' })
    vi.mocked(transparentFs.lstat).mockRejectedValue(failure)
    await expect(ensureCheckoutDeletable('/checkout')).rejects.toThrow(
      '/checkout could not be read (EIO), so Orca deleted nothing.'
    )
  })

  const linuxList = (mountPoint: string) =>
    `21 1 0:20 / / rw - btrfs /dev/a rw\n36 21 0:20 /src ${mountPoint.replaceAll('\\', '\\134').replaceAll(' ', '\\040')} rw,relatime shared:1 - btrfs /dev/a rw\n`
  const macList = (mountPoint: string) =>
    `/dev/disk3s1 on / (apfs, local, journaled)\n//me@nas/share on ${mountPoint} (smbfs, nodev, nosuid)\n`

  it.each([
    { on: 'linux', inside: '/my share\\a', list: linuxList },
    { on: 'linux', inside: '', list: linuxList },
    { on: 'darwin', inside: '/my share (1)', list: macList },
    { on: 'darwin', inside: '', list: macList }
  ])('finds a $on mount at "$inside" behind a linked parent folder', async (mounted) => {
    scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-undeletable-')))
    await mkdir(join(scratch, 'real', 'feature'), { recursive: true })
    await symlink(join(scratch, 'real'), join(scratch, 'linked'))
    const mountPoint = join(scratch, 'real', 'feature') + mounted.inside
    Object.defineProperty(process, 'platform', { value: mounted.on })
    const list = (path: string) => {
      const stdout = mounted.list(path)
      vi.mocked(transparentFs.readUtf8File).mockResolvedValue(stdout)
      vi.mocked(processHost.runProcess).mockResolvedValue({
        code: 0,
        signal: null,
        stdout,
        stderr: '',
        timedOut: false
      } as Awaited<ReturnType<typeof processHost.runProcess>>)
    }

    list(mountPoint)
    await expect(ensureCheckoutDeletable(join(scratch, 'linked', 'feature'))).rejects.toThrow(
      `${mountPoint} is a mounted drive, so Orca deleted nothing.`
    )
    list(join(scratch, 'real', 'feature-2'))
    await ensureCheckoutDeletable(join(scratch, 'linked', 'feature'))
  })
})
