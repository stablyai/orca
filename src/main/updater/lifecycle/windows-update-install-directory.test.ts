import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

  // os.tmpdir() on Windows is itself a well-known Temp root, so the fixture cannot stand for a moved install there.
  it.skipIf(process.platform === 'win32')(
    'pins a moved install matching ns*.tmp/old-install when outside Windows Temp roots',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-install-directory-'))
      roots.push(root)
      const movedInstall = installLayout(join(root, 'nsa98FB.tmp', 'old-install'))
      // Simulate Windows Temp pointing elsewhere so this directory represents a non-Temp moved install.
      expect(
        resolveWindowsUpdateInstallDirectory('win32', join(movedInstall, 'Orca.exe'), [
          'C:\\Users\\alice\\AppData\\Local\\Temp',
          'C:\\'
        ])
      ).toBe(movedInstall)
    }
  )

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
})
