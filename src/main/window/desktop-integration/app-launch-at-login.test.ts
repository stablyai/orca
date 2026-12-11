import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { START_MINIMIZED_ARG } from '../../../shared/app-lifecycle/launch/start-minimized-argv'
import { BACKGROUND_OPEN_ARG } from '../../../shared/app-lifecycle/launch/background-open-argv'
import {
  getLaunchAtLoginState,
  setLaunchAtLoginState,
  shouldStartMainWindowMinimized,
  validateLaunchAtLoginUpdate,
  type ElectronLoginItemsAdapter,
  type LaunchAtLoginEnvironment
} from './app-launch-at-login'
import {
  buildLinuxAutostartDesktopEntry,
  parseLinuxAutostartDesktopEntry,
  resolveLinuxAutostartDesktopFilePath,
  tokenizeFreedesktopExec
} from './linux-autostart-desktop-entry'
import * as fsPromises from 'node:fs/promises'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-launch-at-login-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function createNoopElectronLoginItems(): ElectronLoginItemsAdapter {
  return {
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: () => {
      throw new Error('Unexpected Electron login item write')
    }
  }
}

function createEnvironment(
  overrides: Partial<LaunchAtLoginEnvironment> & {
    platform: NodeJS.Platform
    homedir: string
    userDataPath: string
  }
): LaunchAtLoginEnvironment {
  return {
    isPackaged: true,
    execPath: '/opt/Orca/orca-ide',
    env: {},
    electronLoginItems: createNoopElectronLoginItems(),
    fs: {
      mkdir: fsPromises.mkdir,
      readFile: fsPromises.readFile,
      rename: fsPromises.rename,
      rm: fsPromises.rm,
      writeFile: fsPromises.writeFile
    },
    ...overrides
  }
}

/** Stateful fake matching Electron's exact path+args Windows Run-key semantics. */
function createWindowsLoginItemsFake() {
  type Entry = { name: string; path: string; args: string[]; scope: 'user'; enabled: boolean }
  const entries: Entry[] = []
  const argsEqual = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((value, idx) => value === b[idx])

  const adapter: ElectronLoginItemsAdapter = {
    getLoginItemSettings: (options) => {
      const targetPath = options?.path ?? ''
      const targetArgs = options?.args ?? []
      const matchingPath = entries.filter((entry) => entry.path === targetPath)
      const exactEnabled = matchingPath.some(
        (entry) => entry.enabled && argsEqual(entry.args, targetArgs)
      )
      return {
        openAtLogin: exactEnabled,
        executableWillLaunchAtLogin: matchingPath.some((entry) => entry.enabled),
        launchItems: matchingPath.map((entry) => ({ ...entry, args: [...entry.args] }))
      }
    },
    setLoginItemSettings: (settings) => {
      const targetPath = settings.path ?? ''
      const targetArgs = settings.args ?? []
      const targetName = settings.name ?? 'com.stablyai.orca'
      if (!settings.openAtLogin) {
        for (let i = entries.length - 1; i >= 0; i--) {
          if (
            entries[i].path === targetPath &&
            argsEqual(entries[i].args, targetArgs) &&
            (!settings.name || entries[i].name === settings.name)
          ) {
            entries.splice(i, 1)
          }
        }
        return
      }
      const existingIndex = entries.findIndex(
        (entry) => entry.path === targetPath && entry.name === targetName
      )
      const next: Entry = {
        name: targetName,
        path: targetPath,
        args: [...targetArgs],
        scope: 'user',
        enabled: settings.enabled ?? true
      }
      if (existingIndex !== -1) {
        entries[existingIndex] = next
      } else {
        entries.push(next)
      }
    }
  }

  return { adapter, entries }
}

describe('app-launch-at-login', () => {
  describe('Linux Freedesktop XDG autostart', () => {
    it('resolves $XDG_CONFIG_HOME when absolute and falls back to ~/.config otherwise', () => {
      const home = path.resolve('/home/alice')
      const customConfig = path.resolve('/var/tmp/alice-xdg')
      expect(resolveLinuxAutostartDesktopFilePath({ XDG_CONFIG_HOME: customConfig }, home)).toBe(
        path.join(customConfig, 'autostart', 'orca-ide.desktop')
      )
      expect(resolveLinuxAutostartDesktopFilePath({}, home)).toBe(
        path.join(home, '.config', 'autostart', 'orca-ide.desktop')
      )
      expect(resolveLinuxAutostartDesktopFilePath({ XDG_CONFIG_HOME: 'relative/path' }, home)).toBe(
        path.join(home, '.config', 'autostart', 'orca-ide.desktop')
      )
    })

    it('round-trips normal, minimized, and disabled states on disk', async () => {
      const root = await createTempDir()
      const xdgConfigHome = path.join(root, 'xdg')
      const env = createEnvironment({
        platform: 'linux',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data'),
        execPath: '/opt/Orca/orca-ide',
        env: { XDG_CONFIG_HOME: xdgConfigHome }
      })
      const desktopPath = path.join(xdgConfigHome, 'autostart', 'orca-ide.desktop')

      expect(await getLaunchAtLoginState(env)).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })

      const enabled = await setLaunchAtLoginState({ openAtLogin: true, startMinimized: false }, env)
      expect(enabled).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: true,
        startMinimized: false
      })
      const normalDesktop = await readFile(desktopPath, 'utf8')
      expect(normalDesktop).toContain('[Desktop Entry]\n')
      expect(normalDesktop).toContain('Exec="/opt/Orca/orca-ide"\n')
      expect(normalDesktop).toContain('Icon=orca-ide\n')
      expect(normalDesktop).toContain('StartupWMClass=orca\n')
      expect(normalDesktop).toContain('X-GNOME-Autostart-enabled=true\n')
      expect(normalDesktop).toContain('X-Orca-Managed-Autostart=true\n')

      const minimized = await setLaunchAtLoginState(
        { openAtLogin: true, startMinimized: true },
        env
      )
      expect(minimized).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: true,
        startMinimized: true
      })
      const minimizedDesktop = await readFile(desktopPath, 'utf8')
      expect(minimizedDesktop).toContain(`Exec="/opt/Orca/orca-ide" ${START_MINIMIZED_ARG}\n`)

      const disabled = await setLaunchAtLoginState(
        { openAtLogin: false, startMinimized: true },
        env
      )
      expect(disabled).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })
      await expect(stat(desktopPath)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('prefers APPIMAGE over ephemeral mount execPath', async () => {
      const root = await createTempDir()
      const xdgConfigHome = path.join(root, 'xdg')
      const env = createEnvironment({
        platform: 'linux',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data'),
        execPath: '/tmp/.mount_OrcaXYZ/orca-ide',
        env: {
          XDG_CONFIG_HOME: xdgConfigHome,
          APPIMAGE: '/home/alice/Applications/Orca.AppImage'
        }
      })

      await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)
      const content = await readFile(
        path.join(xdgConfigHome, 'autostart', 'orca-ide.desktop'),
        'utf8'
      )
      expect(content).toContain(
        `Exec="/home/alice/Applications/Orca.AppImage" ${START_MINIMIZED_ARG}\n`
      )
      expect(content).not.toContain('/tmp/.mount_OrcaXYZ')
    })

    it('escapes Freedesktop Exec metacharacters and avoids false positives from path segments', () => {
      const trickyExec = '/home/alice/My "Apps"/orca$1`%f\\--orca-start-minimized/orca-ide'
      const normalEntry = buildLinuxAutostartDesktopEntry(trickyExec, false)
      expect(normalEntry).toContain(
        'Exec="/home/alice/My \\"Apps\\"/orca\\$1\\`%%f\\\\--orca-start-minimized/orca-ide"\n'
      )
      expect(parseLinuxAutostartDesktopEntry(normalEntry)).toEqual({
        openAtLogin: true,
        startMinimized: false
      })

      const minimizedEntry = buildLinuxAutostartDesktopEntry(trickyExec, true)
      expect(parseLinuxAutostartDesktopEntry(minimizedEntry)).toEqual({
        openAtLogin: true,
        startMinimized: true
      })
      expect(
        tokenizeFreedesktopExec(
          '"/home/alice/My \\"Apps\\"/orca\\$1\\`%%f\\\\--orca-start-minimized/orca-ide" --orca-start-minimized'
        )
      ).toEqual([
        '/home/alice/My "Apps"/orca$1`%%f\\--orca-start-minimized/orca-ide',
        '--orca-start-minimized'
      ])
    })

    it('rejects empty paths or paths containing control newlines or NUL bytes', async () => {
      const root = await createTempDir()
      const xdgConfigHome = path.join(root, 'xdg')
      for (const badPath of [
        '',
        '   ',
        '/opt/orca\nHidden=false',
        '/opt/orca\rX=1',
        '/opt/orca\0ide'
      ]) {
        const env = createEnvironment({
          platform: 'linux',
          homedir: path.join(root, 'home'),
          userDataPath: path.join(root, 'user-data'),
          execPath: badPath,
          env: { XDG_CONFIG_HOME: xdgConfigHome }
        })
        await expect(
          setLaunchAtLoginState({ openAtLogin: true, startMinimized: false }, env)
        ).rejects.toThrow('Invalid executable path')
      }
      await expect(
        stat(path.join(xdgConfigHome, 'autostart', 'orca-ide.desktop'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('honors Hidden=true, X-GNOME-Autostart-enabled=false, and ignores non-[Desktop Entry] sections', () => {
      expect(
        parseLinuxAutostartDesktopEntry(
          [
            '[Desktop Entry]',
            'Exec="/opt/Orca/orca-ide" --orca-start-minimized',
            'Hidden=true'
          ].join('\n')
        )
      ).toEqual({ openAtLogin: false, startMinimized: false })

      expect(
        parseLinuxAutostartDesktopEntry(
          [
            '[Desktop Entry]',
            'Exec="/opt/Orca/orca-ide" --orca-start-minimized',
            'X-GNOME-Autostart-enabled=false'
          ].join('\n')
        )
      ).toEqual({ openAtLogin: false, startMinimized: false })

      expect(
        parseLinuxAutostartDesktopEntry(
          [
            '[Other Section]',
            'Hidden=true',
            'Exec="/opt/Orca/orca-ide" --orca-start-minimized',
            '[Desktop Entry]',
            'Exec="/opt/Orca/orca-ide"',
            '[Desktop Action Minimized]',
            'Exec="/opt/Orca/orca-ide" --orca-start-minimized',
            'X-GNOME-Autostart-enabled=false'
          ].join('\n')
        )
      ).toEqual({ openAtLogin: true, startMinimized: false })
    })
  })

  describe('Windows login items', () => {
    it('detects both normal and minimized args and cleanly clears minimized entries on disable', async () => {
      const root = await createTempDir()
      const winFake = createWindowsLoginItemsFake()
      const env = createEnvironment({
        platform: 'win32',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data'),
        execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe',
        electronLoginItems: winFake.adapter
      })

      expect(await getLaunchAtLoginState(env)).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })

      expect(
        await setLaunchAtLoginState({ openAtLogin: true, startMinimized: false }, env)
      ).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: true,
        startMinimized: false
      })

      expect(await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)).toEqual(
        {
          supported: true,
          canModify: true,
          unavailableReason: null,
          openAtLogin: true,
          startMinimized: true
        }
      )
      expect(winFake.entries).toHaveLength(1)
      expect(winFake.entries[0]?.args).toEqual([START_MINIMIZED_ARG])

      expect(
        await setLaunchAtLoginState({ openAtLogin: false, startMinimized: false }, env)
      ).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })
      expect(winFake.entries).toHaveLength(0)
    })

    it('reflects external Windows Task Manager deactivation as disabled', async () => {
      const root = await createTempDir()
      const winFake = createWindowsLoginItemsFake()
      const env = createEnvironment({
        platform: 'win32',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data'),
        execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe',
        electronLoginItems: winFake.adapter
      })

      await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)
      winFake.entries[0]!.enabled = false

      expect(await getLaunchAtLoginState(env)).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })
    })
  })

  describe('macOS login items and startMinimized marker', () => {
    it('round-trips openAtLogin and startMinimized and detects login-minimized startup', async () => {
      const root = await createTempDir()
      const userDataPath = path.join(root, 'user-data')
      let osOpenAtLogin = false
      let osWasOpenedAtLogin = false
      const macAdapter: ElectronLoginItemsAdapter = {
        getLoginItemSettings: () => ({
          openAtLogin: osOpenAtLogin,
          wasOpenedAtLogin: osWasOpenedAtLogin,
          status: osOpenAtLogin ? 'enabled' : 'not-registered'
        }),
        setLoginItemSettings: (settings) => {
          osOpenAtLogin = Boolean(settings.openAtLogin)
        }
      }
      const env = createEnvironment({
        platform: 'darwin',
        homedir: path.join(root, 'home'),
        userDataPath,
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        electronLoginItems: macAdapter
      })

      expect(await setLaunchAtLoginState({ openAtLogin: true, startMinimized: true }, env)).toEqual(
        {
          supported: true,
          canModify: true,
          unavailableReason: null,
          openAtLogin: true,
          startMinimized: true
        }
      )
      expect(await shouldStartMainWindowMinimized([], env)).toBe(false)
      osWasOpenedAtLogin = true
      expect(await shouldStartMainWindowMinimized([], env)).toBe(true)

      // External macOS System Settings disable must override any stale marker.
      osOpenAtLogin = false
      expect(await getLaunchAtLoginState(env)).toEqual({
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      })

      // Disabling removes the marker so a subsequent launch does not start minimized.
      await setLaunchAtLoginState({ openAtLogin: false, startMinimized: false }, env)
      expect(await shouldStartMainWindowMinimized([], env)).toBe(false)
    })
  })

  describe('unpackaged guard, unsupported platform, and launch argv', () => {
    it('returns read-only unpackaged state and refuses writes when unpackaged', async () => {
      const root = await createTempDir()
      for (const platform of ['linux', 'win32', 'darwin'] as const) {
        const env = createEnvironment({
          platform,
          isPackaged: false,
          homedir: path.join(root, 'home'),
          userDataPath: path.join(root, 'user-data')
        })
        expect(await getLaunchAtLoginState(env)).toEqual({
          supported: true,
          canModify: false,
          unavailableReason: 'unpackaged',
          openAtLogin: false,
          startMinimized: false
        })
        await expect(
          setLaunchAtLoginState({ openAtLogin: true, startMinimized: false }, env)
        ).rejects.toThrow('installed desktop app')
      }
    })

    it('returns unsupported-platform state and refuses writes on unsupported OS', async () => {
      const root = await createTempDir()
      const env = createEnvironment({
        platform: 'freebsd',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data')
      })
      expect(await getLaunchAtLoginState(env)).toEqual({
        supported: false,
        canModify: false,
        unavailableReason: 'unsupported-platform',
        openAtLogin: false,
        startMinimized: false
      })
      await expect(
        setLaunchAtLoginState({ openAtLogin: true, startMinimized: false }, env)
      ).rejects.toThrow('not supported')
    })

    it('distinguishes --orca-start-minimized from --orca-background-open and validates IPC payloads', async () => {
      const root = await createTempDir()
      const env = createEnvironment({
        platform: 'linux',
        homedir: path.join(root, 'home'),
        userDataPath: path.join(root, 'user-data')
      })
      expect(
        await shouldStartMainWindowMinimized(['/opt/Orca/orca-ide', START_MINIMIZED_ARG], env)
      ).toBe(true)
      expect(
        await shouldStartMainWindowMinimized(['/opt/Orca/orca-ide', BACKGROUND_OPEN_ARG], env)
      ).toBe(false)
      expect(() => validateLaunchAtLoginUpdate(null)).toThrow('Invalid launch at login update')
      expect(() =>
        validateLaunchAtLoginUpdate({ openAtLogin: 'yes', startMinimized: false })
      ).toThrow('boolean')
      expect(validateLaunchAtLoginUpdate({ openAtLogin: false, startMinimized: true })).toEqual({
        openAtLogin: false,
        startMinimized: false
      })
    })
  })
})
