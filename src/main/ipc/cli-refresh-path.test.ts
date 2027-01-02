import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '#shared/app-lifecycle/app-environment'
import {
  readFreshWindowsUserPathRegistry,
  readWindowsUserPathRegistry
} from '../cli/command-paths/windows-user-path-registry'
import { _resetHydrateShellPathCache } from '../shell-environment/hydrate-shell-path'
import type { IpcHandleListener } from './lazy-ipc-group'
import { registerCliHandlers } from './cli'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, readFile: vi.fn(fs.readFile), rename: vi.fn(fs.rename) }
})
vi.mock('../cli/command-paths/windows-user-path-registry', () => ({
  readWindowsUserPathRegistry: vi.fn(),
  readFreshWindowsUserPathRegistry: vi.fn(),
  invalidateWindowsUserPathRegistryCache: () => {}
}))

// Only POSIX shells support this executable login-shell probe and symlinked Linux package layout.
it.skipIf(process.platform === 'win32')(
  're-probes the Linux login shell PATH only when cli:getInstallStatus requests a refresh',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-cli-refresh-path-'))
    const resourcesPath = join(root, 'opt', 'Orca', 'resources')
    const launcher = join(resourcesPath, 'bin', 'orca-ide')
    const usrBin = join(root, 'usr', 'bin')
    const packageLink = join(usrBin, 'orca-ide')
    const shadowBin = join(root, 'shadow')
    const pathFile = join(root, 'login-path')
    const fakeShell = join(root, 'fake-shell.sh')
    const originalPlatform = process.platform
    const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    const previousAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
    const savedEnv = {
      APPIMAGE: process.env.APPIMAGE,
      HOME: process.env.HOME,
      ORCA_CLI_INSTALL_PATH: process.env.ORCA_CLI_INSTALL_PATH,
      ORCA_TEST_LOGIN_PATH_FILE: process.env.ORCA_TEST_LOGIN_PATH_FILE,
      PATH: process.env.PATH,
      SHELL: process.env.SHELL
    }
    try {
      mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
      mkdirSync(usrBin, { recursive: true })
      mkdirSync(shadowBin, { recursive: true })
      writeFileSync(launcher, '#!/bin/sh\n', { mode: 0o755 })
      symlinkSync(launcher, packageLink)
      writeFileSync(join(shadowBin, 'orca-ide'), '#!/bin/sh\n', { mode: 0o755 })
      writeFileSync(
        fakeShell,
        [
          '#!/bin/sh',
          'IFS= read -r p < "$ORCA_TEST_LOGIN_PATH_FILE"',
          'printf "%s%s%s" __ORCA_SHELL_PATH__ "$p" __ORCA_SHELL_PATH__',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
      writeFileSync(pathFile, `${usrBin}\n`)

      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true })
      delete process.env.APPIMAGE
      delete process.env.ORCA_CLI_INSTALL_PATH
      process.env.HOME = join(root, 'home')
      process.env.ORCA_TEST_LOGIN_PATH_FILE = pathFile
      process.env.SHELL = fakeShell
      setAppEnvironment({
        getPath: () => join(root, 'userData'),
        getAppPath: () => root,
        getVersion: () => '0.0.0',
        isPackaged: () => true,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      _resetHydrateShellPathCache()

      const handlers = new Map<string, IpcHandleListener>()
      registerCliHandlers({ handle: (ch, fn) => void handlers.set(ch, fn) })
      const getInstallStatus = handlers.get('cli:getInstallStatus')
      if (!getInstallStatus) {
        throw new Error('cli:getInstallStatus handler was not registered')
      }
      const getStatus = (args?: { refreshShellPath?: boolean }) =>
        Reflect.apply(getInstallStatus, undefined, [null, args])

      expect(await getStatus()).toMatchObject({
        state: 'not_installed',
        packagedCommandPath: packageLink
      })

      // Another `orca-ide` now shadows the package link: passive reads stay cached,
      // while an explicit Refresh re-probes the login shell and unblocks registration.
      writeFileSync(pathFile, `${shadowBin}:${usrBin}\n`)
      expect(await getStatus()).toMatchObject({
        state: 'not_installed',
        packagedCommandPath: packageLink
      })
      const shadowed = await getStatus({ refreshShellPath: true })
      expect(shadowed).toMatchObject({ state: 'not_installed' })
      expect(shadowed).not.toHaveProperty('packagedCommandPath')

      // Correcting PATH order back to put the package first is picked up on Refresh too.
      writeFileSync(pathFile, `${usrBin}:${shadowBin}\n`)
      expect(await getStatus({ refreshShellPath: true })).toMatchObject({
        state: 'not_installed',
        packagedCommandPath: packageLink
      })
      expect(await getStatus()).toMatchObject({
        state: 'not_installed',
        packagedCommandPath: packageLink
      })
    } finally {
      _resetHydrateShellPathCache()
      if (previousAppEnv) {
        setAppEnvironment(previousAppEnv)
      }
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
      if (originalResourcesPath) {
        Object.defineProperty(process, 'resourcesPath', originalResourcesPath)
      } else {
        Reflect.deleteProperty(process, 'resourcesPath')
      }
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('refreshes an older Windows forwarder on a status read without throwing or undoing a removal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-cli-forwarder-refresh-'))
  const resourcesPath = join(root, '用户', 'resources')
  const launcherPath = join(resourcesPath, 'bin', 'orca.exe')
  const commandPath = join(root, 'orca.cmd')
  const originalPlatform = process.platform
  const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  const originalInstallPath = process.env.ORCA_CLI_INSTALL_PATH
  const previousAppEnv = hasAppEnvironment() ? getAppEnvironment() : null
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const userPath = { state: 'success' as const, value: `${root};C:\\Tools`, expandable: true }
  vi.mocked(readWindowsUserPathRegistry).mockResolvedValue(userPath)
  vi.mocked(readFreshWindowsUserPathRegistry).mockResolvedValue({ ...userPath, value: 'C:\\Tools' })
  const olderForwarder =
    '@echo off\n' +
    'setlocal DisableDelayedExpansion\n' +
    `set "ORCA_LAUNCHER=${launcherPath}"\n` +
    '"%ORCA_LAUNCHER%" %*\n'
  try {
    mkdirSync(join(resourcesPath, 'bin'), { recursive: true })
    writeFileSync(launcherPath, 'stub')
    writeFileSync(commandPath, olderForwarder)
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process, 'resourcesPath', { value: resourcesPath, configurable: true })
    process.env.ORCA_CLI_INSTALL_PATH = commandPath
    setAppEnvironment({
      getPath: () => join(root, 'userData'),
      getAppPath: () => root,
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const handlers = new Map<string, IpcHandleListener>()
    registerCliHandlers({ handle: (channel, listener) => void handlers.set(channel, listener) })
    const call = (channel: string) => Reflect.apply(handlers.get(channel)!, undefined, [null])

    vi.mocked(rename).mockRejectedValueOnce(new Error('rename failed'))
    expect(await call('cli:getInstallStatus')).toMatchObject({
      state: 'stale',
      detail: `${commandPath} contains an older Orca launcher.`
    })
    expect(readFileSync(commandPath, 'utf8')).toBe(olderForwarder)

    expect(await call('cli:getInstallStatus')).toMatchObject({ state: 'installed' })
    expect(readFileSync(commandPath, 'utf8')).toContain('set "ORCA_CODE_PAGE="\r\n')

    writeFileSync(commandPath, '@echo off\necho foreign\n')
    vi.mocked(readFile).mockClear()
    expect(await call('cli:getInstallStatus')).toMatchObject({
      state: 'stale',
      detail: `${commandPath} points to a different launcher.`
    })
    expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === commandPath)).toHaveLength(1)

    writeFileSync(commandPath, olderForwarder)
    vi.mocked(rename).mockImplementationOnce(async () => {
      unlinkSync(commandPath)
      throw new Error('rename failed')
    })
    expect(await call('cli:getInstallStatus')).toMatchObject({ state: 'not_installed' })

    writeFileSync(commandPath, olderForwarder)
    const removalHeld = Promise.withResolvers<void>()
    const releaseRemoval = Promise.withResolvers<typeof userPath>()
    vi.mocked(readWindowsUserPathRegistry).mockImplementationOnce(() => {
      removalHeld.resolve()
      return releaseRemoval.promise
    })
    const removal = call('cli:remove')
    await removalHeld.promise
    vi.mocked(readFile).mockClear()
    const status = call('cli:getInstallStatus')
    // The inspection and the ownership check have both seen the file before it is removed.
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(2))
    await Promise.all(vi.mocked(readFile).mock.results.map((read) => read.value))
    releaseRemoval.resolve(userPath)
    expect(await removal).toMatchObject({ state: 'not_installed' })
    expect(await status).toMatchObject({ state: 'not_installed' })
    expect(existsSync(commandPath)).toBe(false)
  } finally {
    warn.mockRestore()
    if (previousAppEnv) {
      setAppEnvironment(previousAppEnv)
    }
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (originalResourcesPath) {
      Object.defineProperty(process, 'resourcesPath', originalResourcesPath)
    } else {
      Reflect.deleteProperty(process, 'resourcesPath')
    }
    if (originalInstallPath === undefined) {
      delete process.env.ORCA_CLI_INSTALL_PATH
    } else {
      process.env.ORCA_CLI_INSTALL_PATH = originalInstallPath
    }
    await rm(root, { recursive: true, force: true })
  }
})
