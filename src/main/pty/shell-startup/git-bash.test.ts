import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isGitBashAvailableAsync,
  isGitForWindowsBashLauncherPath,
  isGitForWindowsBashPath,
  resolveEffectiveWindowsTerminalShellAsync,
  resolveGitBashPath,
  setGitBashAvailabilityCacheForTests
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

describe('Git Bash async availability cache', () => {
  const originalPlatform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    setGitBashAvailabilityCacheForTests(null)
    vi.unstubAllEnvs()
  })

  it('reuses the warm availability cache for default async probes instead of re-walking disk', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    // Empty search roots ensure an uncached disk walk returns false on every OS, including Windows.
    for (const key of [
      'ProgramFiles',
      'PROGRAMFILES',
      'ProgramW6432',
      'PROGRAMW6432',
      'ProgramFiles(x86)',
      'PROGRAMFILES(X86)',
      'LOCALAPPDATA',
      'LocalAppData',
      'GIT_INSTALL_ROOT',
      'Path',
      'PATH'
    ]) {
      vi.stubEnv(key, '')
    }
    setGitBashAvailabilityCacheForTests(true)

    expect(await isGitBashAvailableAsync()).toBe(true)
    expect(await resolveEffectiveWindowsTerminalShellAsync('git-bash')).toBe('git-bash')
  })
})
