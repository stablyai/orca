import { describe, expect, it } from 'vitest'
import {
  isGitForWindowsBashLauncherPath,
  isGitForWindowsBashPath,
  resolveGitBashPath
} from './git-bash'

const SCOOP = 'C:\\Users\\me\\scoop'
const SCOOP_BASH = `${SCOOP}\\apps\\git\\current\\bin\\bash.exe`

describe('Scoop Git Bash', () => {
  it('resolves the real launcher from the shims PATH entry, never the shim', () => {
    const exists = (path: string): boolean =>
      path === SCOOP_BASH || path === `${SCOOP}\\shims\\bash.exe`
    expect(
      resolveGitBashPath({ platform: 'win32', env: { PATH: `${SCOOP}\\shims` }, exists })
    ).toBe(SCOOP_BASH)
  })

  it.each([`${SCOOP}\\apps\\git\\2.47.1`, 'D:\\Tools\\apps\\git\\current'])(
    'resolves and accepts GIT_INSTALL_ROOT %s under any Scoop root',
    (gitInstallRoot) => {
      const bash = `${gitInstallRoot}\\bin\\bash.exe`
      expect(
        resolveGitBashPath({
          platform: 'win32',
          env: { GIT_INSTALL_ROOT: gitInstallRoot },
          exists: (path) => path === bash
        })
      ).toBe(bash)
      expect(isGitForWindowsBashLauncherPath(bash, { exists: () => false })).toBe(true)
    }
  )

  it('treats Scoop Git as Git Bash while still refusing MSYS2 bash', () => {
    expect(isGitForWindowsBashPath(`${SCOOP}\\apps\\git\\2.47.1\\usr\\bin\\bash.exe`)).toBe(true)
    expect(isGitForWindowsBashPath('C:\\msys64\\usr\\bin\\bash.exe')).toBe(false)
    expect(
      isGitForWindowsBashLauncherPath('C:\\apps\\git\\usr\\bin\\bash.exe', { exists: () => false })
    ).toBe(false)
  })
})
