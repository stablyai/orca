import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { CliInstaller } from '../cli-installer'
import { resolveCliInstallEnvironment } from '../installation/cli-install-environment'
import type { CliInstallerOptions } from '../installation/cli-installer-contracts'
import { isPathInsideOrEqual } from './cli-install-path-format'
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

it('never puts the temporary copy left by a failed Windows update on PATH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cli-staging-'))
  try {
    const resourcesPath = join(root, 'nsk4F2A.tmp', 'old-install', 'resources')
    mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
    writeFileSync(join(resourcesPath, 'bin', 'orca.exe'), 'stub')
    const written: string[] = []
    const options: CliInstallerOptions = {
      platform: 'win32',
      isPackaged: true,
      resourcesPath,
      userDataPath: join(root, 'userData'),
      execPath: join(root, 'Orca.exe'),
      appPath: root,
      homePath: root,
      localAppDataPath: root,
      userPathReader: async () => ({ state: 'success', value: 'C:\\Tools', expandable: true }),
      userPathWriter: async (next) => {
        written.push(next)
      },
      userPathCacheInvalidator: () => {}
    }
    const installer = new CliInstaller(options)

    await installer.install().catch(() => undefined)
    expect(written).toEqual([])
    expect(await installer.getStatus()).toMatchObject({ supported: false, state: 'unsupported' })

    // Registering the reinstalled app drops an entry an older build left for that copy.
    const otherBin = join(root, 'nsOther.tmp', 'old-install', 'resources', 'bin')
    mkdirSync(otherBin, { recursive: true })
    writeFileSync(join(otherBin, 'other.exe'), 'stub')
    const installedResources = join(root, 'Orca', 'resources')
    mkdirSync(join(installedResources, 'bin'), { recursive: true })
    writeFileSync(join(installedResources, 'bin', 'orca.exe'), 'stub')
    await new CliInstaller({
      ...options,
      resourcesPath: installedResources,
      // A variable can hold several folders, so its entry must survive.
      windowsEnvironment: { MYPATHS: `${join(root, 'tools')};${join(resourcesPath, 'bin')}` },
      userPathReader: async () => ({
        state: 'success',
        value: `%MYPATHS%;${otherBin};%BASE%\\AppData\\Local\\Temp\\nsk1.tmp\\old-install\\resources\\bin;${join(resourcesPath, 'bin')};C:\\Tools`,
        expandable: true
      })
    }).install()
    expect(written).toEqual([
      `%MYPATHS%;${otherBin};%BASE%\\AppData\\Local\\Temp\\nsk1.tmp\\old-install\\resources\\bin;C:\\Tools;${join(installedResources, 'bin')}`
    ])
  } finally {
    removeTreeSync(root)
  }
})

// Creating links needs elevation on Windows, and only Linux packages ship this command.
it.skipIf(process.platform === 'win32')(
  "finds the Linux package's own command and leaves it in place on remove",
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-cli-package-'))
    try {
      // rpm-ostree systems link /opt elsewhere.
      mkdirSync(join(root, 'var', 'opt'), { recursive: true })
      symlinkSync(join(root, 'var', 'opt'), join(root, 'opt'))
      const resourcesPath = join(root, 'opt', 'Orca', 'resources')
      const launcher = join(resourcesPath, 'bin', 'orca-ide')
      const usrBin = join(root, 'usr', 'bin')
      const packageLink = join(usrBin, 'orca-ide')
      mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
      mkdirSync(usrBin, { recursive: true })
      writeFileSync(launcher, '#!/bin/sh\n', { mode: 0o755 })
      symlinkSync(join(root, 'var', 'opt', 'Orca', 'resources', 'bin', 'orca-ide'), packageLink)
      const createInstaller = (pathEnv: string): CliInstaller =>
        new CliInstaller({
          platform: 'linux',
          isPackaged: true,
          resourcesPath,
          userDataPath: join(root, 'userData'),
          execPath: join(root, 'opt', 'Orca', 'orca-ide'),
          appPath: root,
          homePath: join(root, 'home'),
          processPathEnv: pathEnv,
          appImagePath: null
        })
      const installer = createInstaller(`${join(resourcesPath, 'bin')}:${usrBin}`)

      expect(await installer.getStatus()).toMatchObject({
        state: 'not_installed',
        packagedCommandPath: packageLink
      })
      await installer.remove()
      expect(existsSync(packageLink)).toBe(true)

      // Another program's command earlier on PATH is the one a shell would run.
      const shadow = join(root, 'shadow')
      mkdirSync(shadow)
      writeFileSync(join(shadow, 'orca-ide'), '#!/bin/sh\n', { mode: 0o755 })
      expect(await createInstaller(`${shadow}:${usrBin}`).getStatus()).not.toHaveProperty(
        'packagedCommandPath'
      )
    } finally {
      removeTreeSync(root)
    }
  }
)

describe('isPathInsideOrEqual', () => {
  it('accepts child names starting with .. while rejecting parent traversal', () => {
    const root = join(tmpdir(), 'orca-cli-root')
    expect(isPathInsideOrEqual(root, join(root, '..env'))).toBe(true)
    expect(isPathInsideOrEqual(root, join(root, '..local', 'settings.json'))).toBe(true)
    expect(isPathInsideOrEqual(root, join(root, '..'))).toBe(false)
    expect(isPathInsideOrEqual(root, join(root, '..', 'escape.env'))).toBe(false)
  })
})

describe('POSIX CLI PATH probe', () => {
  it('finds a folder PATH lists with trailing or repeated slashes', async () => {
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
  })
})
