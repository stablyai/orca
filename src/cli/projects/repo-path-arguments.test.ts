import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveRepoPathArgument } from './repo-path-arguments'

describe('resolveRepoPathArgument from a legacy WSL shell', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const originalDistro = process.env.ORCA_CLI_WSL_DISTRO

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    if (originalDistro === undefined) {
      delete process.env.ORCA_CLI_WSL_DISTRO
    } else {
      process.env.ORCA_CLI_WSL_DISTRO = originalDistro
    }
  })

  it('reads a Linux absolute path as a distro file when cwd is a /mnt drive', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.ORCA_CLI_WSL_DISTRO = 'Ubuntu'

    expect(resolveRepoPathArgument('/home/me/../me/shot.png', 'C:\\src\\app', false)).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\shot.png'
    )
  })

  it('reads a /mnt drive path as the Windows drive path', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.ORCA_CLI_WSL_DISTRO = 'Ubuntu'

    expect(
      resolveRepoPathArgument('/mnt/c/Users/me/shot.png', '\\\\wsl$\\Ubuntu\\home', false)
    ).toBe('C:\\Users\\me\\shot.png')
  })

  it('climbs out of the mounted drive for a relative path', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.ORCA_CLI_WSL_DISTRO = 'Ubuntu'

    expect(resolveRepoPathArgument('../../../home/me/shot.png', 'C:\\proj', false)).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\shot.png'
    )
    expect(resolveRepoPathArgument('out/shot.png', 'C:\\proj', false)).toBe(
      'C:\\proj\\out\\shot.png'
    )
  })

  it('leaves a drive-relative path to Windows', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.ORCA_CLI_WSL_DISTRO = 'Ubuntu'

    // Windows reads `C:notes` against the drive's own directory, never against the distro mount.
    expect(resolveRepoPathArgument('C:notes', 'C:\\proj', false)).toBe(
      resolve('C:\\proj', 'C:notes')
    )
  })

  it('leaves a relative path under a network share to the native resolver', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.ORCA_CLI_WSL_DISTRO = 'Ubuntu'

    const cwd = '\\\\server\\share\\proj'
    expect(resolveRepoPathArgument('out/shot.png', cwd, false)).toBe(resolve(cwd, 'out/shot.png'))
  })
})
