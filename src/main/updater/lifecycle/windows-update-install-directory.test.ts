import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAutoRestartAfterUpdateAvailability } from '../install/auto-restart-availability'
import { isWindowsProtectedInstallDirectory } from '../install/windows-protected-install-dir'
import { resolveWindowsUpdateInstallDirectory } from './windows-update-install-directory'

const roots: string[] = []

function installLayout(directory: string): string {
  mkdirSync(join(directory, 'locales'), { recursive: true })
  mkdirSync(join(directory, 'resources'), { recursive: true })
  writeFileSync(join(directory, 'Orca.exe'), '')
  writeFileSync(join(directory, 'Uninstall Orca.exe'), '')
  return directory
}

describe('resolveWindowsUpdateInstallDirectory', () => {
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // Pinning the uninstaller's staging copy registers a Temp folder as InstallLocation (#54220).
  it('pins a moved install but not the uninstaller staging copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-install-directory-'))
    roots.push(root)
    expect(
      resolveWindowsUpdateInstallDirectory(
        'win32',
        join(installLayout(join(root, 'moved')), 'Orca.exe')
      )
    ).toBe(join(root, 'moved'))
    // GetTempFileName does not zero-pad its hex counter, so $PLUGINSDIR can be nsk1D.tmp.
    for (const pluginsDirectory of ['nsa98FB.tmp', 'nsk1D.tmp']) {
      expect(
        resolveWindowsUpdateInstallDirectory(
          'win32',
          join(installLayout(join(root, pluginsDirectory, 'old-install')), 'Orca.exe')
        )
      ).toBeUndefined()
    }
  })

  it('rejects staging copies under well-known Windows Temp paths even without matching env roots', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-install-directory-'))
    roots.push(root)
    for (const segments of [
      ['AppData', 'Local', 'Temp', 'nsa98FB.tmp', 'old-install'],
      ['Windows', 'Temp', 'nsk1D.tmp', 'old-install']
    ]) {
      const staged = installLayout(join(root, ...segments))
      expect(
        resolveWindowsUpdateInstallDirectory('win32', join(staged, 'Orca.exe'), [])
      ).toBeUndefined()
    }
  })

  it('detects Program Files roots for unattended Windows restart UAC safety', () => {
    const env = { SystemDrive: 'D:', ProgramW6432: 'E:\\Apps\\Programs\\' }
    expect(isWindowsProtectedInstallDirectory('C:\\Program Files\\Orca\\Orca.exe', {})).toBe(true)
    expect(isWindowsProtectedInstallDirectory('c:\\program files (x86)\\Orca\\Orca.exe', {})).toBe(
      true
    )
    expect(isWindowsProtectedInstallDirectory('D:\\Program Files\\Orca\\Orca.exe', env)).toBe(true)
    expect(isWindowsProtectedInstallDirectory('E:\\Apps\\Programs\\Orca\\Orca.exe', env)).toBe(true)
    expect(
      isWindowsProtectedInstallDirectory(
        'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe',
        env
      )
    ).toBe(false)
    expect(isWindowsProtectedInstallDirectory('C:\\Program Files Custom\\Orca\\Orca.exe', {})).toBe(
      false
    )
  })

  it('reports automatic idle restart availability for macOS, Windows Program Files, per-user Windows, and Linux packages', () => {
    expect(
      resolveAutoRestartAfterUpdateAvailability({
        platform: 'darwin',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        linuxPackageType: 'non-root'
      })
    ).toEqual({ supported: true })
    expect(
      resolveAutoRestartAfterUpdateAvailability({
        platform: 'win32',
        execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe',
        env: {},
        linuxPackageType: 'non-root'
      })
    ).toEqual({ supported: true })
    expect(
      resolveAutoRestartAfterUpdateAvailability({
        platform: 'win32',
        execPath: 'C:\\Program Files\\Orca\\Orca.exe',
        env: {},
        linuxPackageType: 'non-root'
      })
    ).toEqual({ supported: false, reason: 'windows-program-files' })
    expect(
      resolveAutoRestartAfterUpdateAvailability({
        platform: 'linux',
        execPath: '/opt/Orca/orca',
        linuxPackageType: 'non-root'
      })
    ).toEqual({ supported: true })
    const unsupportedTypes: ('deb' | 'rpm' | 'unusable')[] = ['deb', 'rpm', 'unusable']
    for (const linuxPackageType of unsupportedTypes) {
      expect(
        resolveAutoRestartAfterUpdateAvailability({
          platform: 'linux',
          execPath: '/opt/Orca/orca',
          linuxPackageType
        })
      ).toEqual({ supported: false, reason: 'unsupported-linux-package' })
    }
  })
})
