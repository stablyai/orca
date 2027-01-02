import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromises from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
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

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})

it('refreshes and removes older Windows forwarders for non-ASCII launchers while leaving altered ones alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cli-legacy-forwarder-'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const launcherFolder = '用户 \uFFFD 100%'
    const resourcesPath = join(root, launcherFolder, 'orca', 'resources')
    const binDir = join(resourcesPath, 'bin')
    const launcherPath = join(binDir, 'orca.exe')
    const commandDir = join(root, 'cmd-bin')
    const commandPath = join(commandDir, 'orca.cmd')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(commandDir, { recursive: true })
    writeFileSync(launcherPath, 'stub')

    const escapedLauncher = launcherPath.replaceAll('%', '%%')
    const legacyForwarder =
      '@echo off\n' +
      'setlocal DisableDelayedExpansion\n' +
      `set "ORCA_LAUNCHER=${escapedLauncher}"\n` +
      '"%ORCA_LAUNCHER%" %*\n'
    writeFileSync(commandPath, legacyForwarder, 'utf8')

    let registryPath = `${commandDir};C:\\Tools`
    const installer = new CliInstaller({
      platform: 'win32',
      isPackaged: true,
      resourcesPath,
      userDataPath: join(root, 'userData'),
      execPath: join(root, 'Orca.exe'),
      appPath: root,
      homePath: root,
      localAppDataPath: root,
      commandPathOverride: commandPath,
      userPathReader: async () => ({ state: 'success', value: registryPath, expandable: true }),
      userPathWriter: async (next) => {
        registryPath = next
      },
      userPathCacheInvalidator: () => {}
    })

    const older = { state: 'stale', detail: `${commandPath} contains an older Orca launcher.` }
    expect(await installer.getStatus()).toMatchObject(older)

    await installer.remove()
    expect(existsSync(commandPath)).toBe(false)
    expect(registryPath).toBe('C:\\Tools')

    const expectedCurrentForwarder = [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'set "ERRORLEVEL="',
      'set "ORCA_CODE_PAGE="',
      'for /f "tokens=2 delims=:." %%c in (\'"%SystemRoot%\\System32\\chcp.com" 2^>nul\') do set /a ORCA_CODE_PAGE=%%c 2>nul',
      'if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" "%SystemRoot%\\System32\\chcp.com" 65001 >nul 2>nul',
      `set "ORCA_LAUNCHER=${escapedLauncher}"`,
      '"%ORCA_LAUNCHER%" %*',
      'set "ORCA_EXIT=%errorlevel%"',
      'if defined ORCA_CODE_PAGE if not "%ORCA_CODE_PAGE%"=="65001" "%SystemRoot%\\System32\\chcp.com" %ORCA_CODE_PAGE% >nul 2>nul',
      'exit /b %ORCA_EXIT%',
      ''
    ].join('\r\n')
    const refresh = async () => {
      await installer.refreshOlderWindowsForwarder(await installer.getStatus())
      return installer.getStatus()
    }
    writeFileSync(commandPath, legacyForwarder, 'utf8')
    expect(await refresh()).toMatchObject({ ...older, pathConfigured: false })
    expect(readFileSync(commandPath, 'utf8')).toBe(legacyForwarder)
    expect(registryPath).toBe('C:\\Tools')
    expect(await installer.install()).toMatchObject({ state: 'installed', pathConfigured: true })
    expect(readFileSync(commandPath, 'utf8')).toBe(expectedCurrentForwarder)
    expect(registryPath).toBe(`C:\\Tools;${commandDir}`)

    writeFileSync(commandPath, legacyForwarder, 'utf8')
    expect(await refresh()).toMatchObject({ state: 'installed' })
    expect(readFileSync(commandPath, 'utf8')).toBe(expectedCurrentForwarder)
    expect(registryPath).toBe(`C:\\Tools;${commandDir}`)
    vi.mocked(rename).mockClear()
    expect(await refresh()).toMatchObject({ state: 'installed' })
    expect(rename).not.toHaveBeenCalled()

    await installer.remove()
    expect(existsSync(commandPath)).toBe(false)
    expect(await refresh()).toMatchObject({ state: 'not_installed' })
    expect(readdirSync(commandDir)).toEqual([])

    registryPath = `${commandDir};C:\\Tools`
    writeFileSync(commandPath, legacyForwarder, 'utf8')
    vi.mocked(rename).mockRejectedValueOnce(new Error('rename failed'))
    await expect(refresh()).rejects.toThrow('rename failed')
    expect(readFileSync(commandPath, 'utf8')).toBe(legacyForwarder)
    expect(readdirSync(commandDir)).toEqual(['orca.cmd'])
    expect(await installer.getStatus()).toMatchObject(older)
    vi.mocked(rename).mockRejectedValueOnce(new Error('rename failed'))
    vi.mocked(rm).mockRejectedValueOnce(new Error('cleanup failed'))
    await expect(refresh()).rejects.toThrow('rename failed')
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'cleanup failed')
    await installer.remove()
    for (const leftover of readdirSync(commandDir)) {
      await rm(join(commandDir, leftover))
    }

    const otherTarget = join(root, launcherFolder, 'other', 'orca.exe').replaceAll('%', '%%')
    const legacyBytes = Buffer.from(legacyForwarder, 'utf8')
    const replacementUtf8 = Buffer.from([0xef, 0xbf, 0xbd])
    const replacementIndex = legacyBytes.indexOf(replacementUtf8)
    expect(replacementIndex).toBeGreaterThan(-1)
    const invalidUtf8Forwarder = Buffer.concat([
      legacyBytes.subarray(0, replacementIndex),
      // Same length, and also decodes to U+FFFD.
      Buffer.from([0xf0, 0x9f, 0x98]),
      legacyBytes.subarray(replacementIndex + replacementUtf8.length)
    ])
    const refusedContents = [
      Buffer.from('@echo off\necho foreign\n', 'utf8'),
      Buffer.from(`${legacyForwarder}echo extra\n`, 'utf8'),
      Buffer.from(
        '@echo off\n' +
          'setlocal DisableDelayedExpansion\n' +
          `set "ORCA_LAUNCHER=${otherTarget}"\n` +
          '"%ORCA_LAUNCHER%" %*\n',
        'utf8'
      ),
      invalidUtf8Forwarder
    ]
    for (const content of refusedContents) {
      writeFileSync(commandPath, content)
      registryPath = `${commandDir};C:\\Tools`
      expect(await refresh()).toMatchObject({
        state: 'stale',
        detail: `${commandPath} points to a different launcher.`
      })
      await expect(installer.remove()).rejects.toThrow('Refusing to remove')
      expect(readFileSync(commandPath)).toEqual(content)
      expect(readdirSync(commandDir)).toEqual(['orca.cmd'])
      expect(registryPath).toBe(`${commandDir};C:\\Tools`)
    }
  } finally {
    warn.mockRestore()
    removeTreeSync(root)
  }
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
