import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { CliInstaller } from '../cli-installer'
import { resolveCliInstallEnvironment } from '../installation/cli-install-environment'
import { isPathInsideOrEqual, samePathEntry, uniquePathEntries } from './cli-install-path-format'
import { CliPathRegistration } from './cli-path-registration'

describe('Windows CLI PATH registration with quoted entries', () => {
  it('recognizes, avoids duplicating, and removes quoted user PATH entries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-cli-path-'))
    try {
      const localAppData = join(root, 'John Smith', 'Local')
      const resourcesPath = join(localAppData, 'Programs', 'orca', 'resources')
      const binDir = join(resourcesPath, 'bin')
      mkdirSync(binDir, { recursive: true })
      writeFileSync(join(binDir, 'orca.exe'), 'stub')

      let registryPath = `"%LOCALAPPDATA%\\Programs\\orca\\resources\\bin\\";C:\\Tools`
      const written: [string, boolean][] = []
      const installer = new CliInstaller({
        platform: 'win32',
        isPackaged: true,
        resourcesPath,
        userDataPath: join(root, 'userData'),
        execPath: join(root, 'Orca.exe'),
        appPath: root,
        homePath: root,
        localAppDataPath: localAppData,
        userPathReader: async () => ({ state: 'success', value: registryPath, expandable: true }),
        userPathWriter: async (next, expandable) => {
          written.push([next, expandable])
          registryPath = next
        },
        userPathCacheInvalidator: () => {},
        windowsEnvironment: { LOCALAPPDATA: localAppData }
      })

      expect(await installer.getStatus()).toMatchObject({
        state: 'installed',
        pathConfigured: true
      })

      await installer.install()
      expect(written).toEqual([])

      registryPath = `"${binDir}";"C:\\Program Files\\Tools"`
      await installer.remove()
      // The REG_EXPAND_SZ type must survive the write, or Windows stops expanding %VAR% entries.
      expect(written).toEqual([['"C:\\Program Files\\Tools"', true]])
    } finally {
      removeTreeSync(root)
    }
  })
})

describe('isPathInsideOrEqual', () => {
  it('accepts child names starting with .. while rejecting parent traversal', () => {
    const root = join(tmpdir(), 'orca-cli-root')
    expect(isPathInsideOrEqual(root, join(root, '..env'))).toBe(true)
    expect(isPathInsideOrEqual(root, join(root, '..local', 'settings.json'))).toBe(true)
    expect(isPathInsideOrEqual(root, join(root, '..'))).toBe(false)
    expect(isPathInsideOrEqual(root, join(root, '..', 'escape.env'))).toBe(false)
  })
})

describe('POSIX CLI PATH matching with trailing and duplicate slashes', () => {
  it('treats trailing and repeated slashes as configured on Linux/macOS while keeping root distinct', async () => {
    const registration = new CliPathRegistration(
      resolveCliInstallEnvironment({
        platform: 'linux',
        isPackaged: true,
        resourcesPath: '/opt/orca/resources',
        userDataPath: '/home/alice/.config/orca',
        execPath: '/opt/orca/orca',
        appPath: '/opt/orca',
        homePath: '/home/alice',
        processPathEnv: '/home/alice/.local/bin/:/usr/local//bin/:/usr/bin'
      }),
      {}
    )

    expect(await registration.probePathConfiguration('/home/alice/.local/bin')).toEqual({
      configured: true,
      detail: null
    })
    expect(await registration.probePathConfiguration('/usr/local/bin')).toEqual({
      configured: true,
      detail: null
    })
    expect(samePathEntry('darwin', '/usr/local/bin/', '/usr/local/bin')).toBe(true)
    expect(samePathEntry('darwin', '/', '///')).toBe(true)
    expect(samePathEntry('darwin', '/', '/bin')).toBe(false)
    expect(
      uniquePathEntries('darwin', ['/usr/local/bin/', '/usr/local/bin', '/opt/homebrew/bin'])
    ).toEqual(['/usr/local/bin/', '/opt/homebrew/bin'])
  })
})
