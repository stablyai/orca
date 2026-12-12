import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
      const written: string[] = []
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
        userPathWriter: async (next, _expandable) => {
          written.push(next)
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
      expect(written).toEqual(['"C:\\Program Files\\Tools"'])
    } finally {
      removeTreeSync(root)
    }
  })

  it('preserves REG_EXPAND_SZ expandable flag when adding and removing Windows user PATH entries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-cli-path-expand-'))
    try {
      const localAppData = join(root, 'Local')
      const resourcesPath = join(localAppData, 'Programs', 'orca', 'resources')
      const binDir = join(resourcesPath, 'bin')
      mkdirSync(binDir, { recursive: true })
      writeFileSync(join(binDir, 'orca.exe'), 'stub')

      for (const expandable of [true, false]) {
        let registryPath = expandable ? '%LOCALAPPDATA%\\agy\\bin;C:\\Tools' : 'C:\\Tools'
        const initialPath = registryPath
        const written: { value: string; expandable: boolean }[] = []
        const installer = new CliInstaller({
          platform: 'win32',
          isPackaged: true,
          resourcesPath,
          userDataPath: join(root, 'userData'),
          execPath: join(root, 'Orca.exe'),
          appPath: root,
          homePath: root,
          localAppDataPath: localAppData,
          userPathReader: async () => ({ state: 'success', value: registryPath, expandable }),
          userPathWriter: async (next, nextExpandable) => {
            written.push({ value: next, expandable: nextExpandable })
            registryPath = next
          },
          userPathCacheInvalidator: () => {},
          windowsEnvironment: { LOCALAPPDATA: localAppData }
        })

        await installer.install()
        expect(written).toEqual([{ value: `${initialPath};${binDir}`, expandable }])

        await installer.remove()
        expect(written).toEqual([
          { value: `${initialPath};${binDir}`, expandable },
          { value: initialPath, expandable }
        ])
      }
    } finally {
      removeTreeSync(root)
    }
  })
})
