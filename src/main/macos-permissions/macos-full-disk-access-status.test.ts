import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MACOS_SYSTEM_TCC_DB_PATH, probeMacosFullDiskAccess } from './macos-full-disk-access-status'

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

const USER_HOME = '/Users/alice'
const USER_TCC_DB = join(USER_HOME, 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db')

describe('probeMacosFullDiskAccess', () => {
  it('returns granted or denied directly when the per-user TCC database exists', async () => {
    const grantedProbe = vi.fn(async () => {})
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: grantedProbe })
    ).toBe('granted')
    expect(grantedProbe).toHaveBeenCalledTimes(1)
    expect(grantedProbe).toHaveBeenCalledWith(USER_TCC_DB)

    const deniedProbe = vi.fn(async () => {
      throw errno('EPERM')
    })
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: deniedProbe })
    ).toBe('denied')
    expect(deniedProbe).toHaveBeenCalledTimes(1)
  })

  it('falls back to the system TCC database when the per-user database is missing (ENOENT/ENOTDIR)', async () => {
    const grantedOnSystem = vi.fn(async (filePath: string) => {
      if (filePath === USER_TCC_DB) {
        throw errno('ENOENT')
      }
    })
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: grantedOnSystem })
    ).toBe('granted')
    expect(grantedOnSystem.mock.calls.map(([p]) => p)).toEqual([
      USER_TCC_DB,
      MACOS_SYSTEM_TCC_DB_PATH
    ])

    const deniedOnSystem = vi.fn(async (filePath: string) => {
      throw errno(filePath === USER_TCC_DB ? 'ENOTDIR' : 'EPERM')
    })
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: deniedOnSystem })
    ).toBe('denied')

    const missingBoth = vi.fn(async () => {
      throw errno('ENOENT')
    })
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: missingBoth })
    ).toBe('unknown')
  })

  it('returns unknown without falling back on non-missing errors', async () => {
    const ioErrorProbe = vi.fn(async () => {
      throw errno('EIO')
    })
    expect(
      await probeMacosFullDiskAccess({ homeDirectory: USER_HOME, readProbe: ioErrorProbe })
    ).toBe('unknown')
    expect(ioErrorProbe).toHaveBeenCalledTimes(1)
  })
})
