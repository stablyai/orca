import { readlinkSync, symlinkSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { CliInstaller } from '../cli-installer'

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

it.skipIf(process.platform === 'win32')(
  'never follows PATH to a second macOS link on an uninstall retry',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-cli-remove-'))
    try {
      const launcher = join(root, 'bin', 'orca')
      const first = join(root, 'first')
      const second = join(root, 'second')
      const approved = join(first, 'orca')
      for (const dir of [join(root, 'bin'), first, second]) {
        mkdirSync(dir)
      }
      writeFileSync(launcher, 'stub', { mode: 0o755 })
      symlinkSync(launcher, approved)
      symlinkSync(launcher, join(second, 'orca'))
      const installer = new CliInstaller({
        platform: 'darwin',
        isPackaged: true,
        defaultMacCommandPath: approved,
        processPathEnv: [first, second].join(':'),
        resourcesPath: root,
        appPath: root,
        userDataPath: join(root, 'data'),
        homePath: root,
        execPath: join(root, 'Orca')
      })
      expect((await installer.getStatus()).commandPath).toBe(approved)
      expect(await installer.remove(approved)).toMatchObject({
        commandPath: approved,
        state: 'not_installed'
      })
      expect((await installer.getStatus()).commandPath).toBe(join(second, 'orca'))
      await installer.remove(approved)
      expect(readlinkSync(join(second, 'orca'))).toBe(launcher)
    } finally {
      removeTreeSync(root)
    }
  }
)
