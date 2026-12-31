import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NsisUpdater } from 'electron-updater'
import { prepareWindowsUpdateRelaunch } from './windows-administrator-update'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
})

vi.mock('electron', () => ({ app: {} }))

const KEPT = ['--updated', '--orca-keep-administrator', '/S', '--force-run', '/D=D:\\Apps\\Orca']
const DROPPED = ['--updated', '/S', '--force-run', '/D=D:\\Apps\\Orca']

async function installerArgs(...installs: (boolean | null)[][]): Promise<string[]> {
  const launched: string[][] = []
  const updater = Object.assign(Object.create(NsisUpdater.prototype), {
    installDirectory: 'D:\\Apps\\Orca',
    downloadedUpdateHelper: { file: 'C:\\cache\\orca-setup.exe', packageFile: null },
    spawnLog: async (_command: string, args: string[]) => {
      launched.push(args)
      return true
    }
  })
  for (const answers of installs) {
    await prepareWindowsUpdateRelaunch(updater, async () => answers.shift() ?? null)
  }
  updater.doInstall({ isSilent: true, isForceRunAfter: true, isAdminRightsRequired: false })
  return launched[0]!
}

it('keeps /D= last and preserves only confirmed administrator rights across an update', async () => {
  expect(await installerArgs([null, true])).toEqual(KEPT)
  expect(await installerArgs([true], [true])).toEqual(KEPT)
  expect(await installerArgs([false])).toEqual(DROPPED)
  expect(await installerArgs([null, null])).toEqual(DROPPED)
  await expect(prepareWindowsUpdateRelaunch({}, async () => true)).resolves.toBeUndefined()
})
