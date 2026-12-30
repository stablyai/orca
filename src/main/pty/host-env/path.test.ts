import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDaemonPtyEnvironment } from '../../daemon/pty-subprocess/spawn-environment'

const LAUNCH_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const SEEDED_TAIL = '/Users/me/.volta/bin:/Users/me/.local/share/mise/shims:/opt/homebrew/bin'

describe('restoreLauncherInheritedPath (#17446)', () => {
  let root = ''

  afterEach(() => {
    vi.doUnmock('electron')
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.resetModules()
    if (root) {
      rmSync(root, { recursive: true, force: true })
      root = ''
    }
  })

  it('restores POSIX launcher PATH for unset, inherited seeded, and caller-prefixed envs while keeping custom PATHs', async () => {
    vi.stubEnv('PATH', LAUNCH_PATH)
    vi.stubEnv('APPDIR', undefined)
    vi.resetModules()
    const { restoreLauncherInheritedPath } = await import('./path')

    const seededPath = `${LAUNCH_PATH}:${SEEDED_TAIL}`
    vi.stubEnv('PATH', seededPath)

    const unsetEnv: Record<string, string> = {}
    restoreLauncherInheritedPath(unsetEnv, 'darwin')
    expect(unsetEnv.PATH).toBe(LAUNCH_PATH)

    const inheritedEnv: Record<string, string> = { PATH: seededPath }
    restoreLauncherInheritedPath(inheritedEnv, 'darwin')
    expect(inheritedEnv.PATH).toBe(LAUNCH_PATH)

    const prefixedEnv: Record<string, string> = { PATH: `/agent-teams-shim:${seededPath}` }
    restoreLauncherInheritedPath(prefixedEnv, 'darwin')
    expect(prefixedEnv.PATH).toBe(`/agent-teams-shim:${LAUNCH_PATH}`)

    const customEnv: Record<string, string> = { PATH: '/custom/bin:/usr/bin' }
    restoreLauncherInheritedPath(customEnv, 'darwin')
    expect(customEnv.PATH).toBe('/custom/bin:/usr/bin')
  })

  it('falls back to minimal POSIX PATH instead of seeded PATH when launch PATH was unset', async () => {
    vi.stubEnv('PATH', undefined)
    vi.stubEnv('APPDIR', undefined)
    vi.resetModules()
    const { restoreLauncherInheritedPath } = await import('./path')

    const seededPath = `${SEEDED_TAIL}:/usr/bin:/bin`
    vi.stubEnv('PATH', seededPath)

    const unsetEnv: Record<string, string> = {}
    restoreLauncherInheritedPath(unsetEnv, 'linux')
    expect(unsetEnv.PATH).toBe('/usr/bin:/bin')

    const inheritedEnv: Record<string, string> = { PATH: seededPath }
    restoreLauncherInheritedPath(inheritedEnv, 'linux')
    expect(inheritedEnv.PATH).toBe('/usr/bin:/bin')
  })

  it.skipIf(process.platform === 'win32')(
    'strips AppImage mount from restored launcher PATH and matches pre-stripped local PTY envs',
    async () => {
      const appDir = '/tmp/.mount_Orca123'
      const rawLaunchPath = `${appDir}/usr/bin:/usr/local/bin:/usr/bin:/bin`
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      vi.stubEnv('APPDIR', appDir)
      vi.stubEnv('PATH', rawLaunchPath)
      vi.resetModules()
      const { restoreLauncherInheritedPath } = await import('./path')

      const seededWithMount = `/home/me/.volta/bin:${rawLaunchPath}:/home/me/.local/share/mise/shims`
      const seededWithoutMount =
        '/home/me/.volta/bin:/usr/local/bin:/usr/bin:/bin:/home/me/.local/share/mise/shims'
      vi.stubEnv('PATH', seededWithMount)

      const daemonEnv: Record<string, string> = {}
      restoreLauncherInheritedPath(daemonEnv, 'linux')
      expect(daemonEnv.PATH).toBe('/usr/local/bin:/usr/bin:/bin')

      const localPtyEnv: Record<string, string> = { PATH: seededWithoutMount }
      restoreLauncherInheritedPath(localPtyEnv, 'linux')
      expect(localPtyEnv.PATH).toBe('/usr/local/bin:/usr/bin:/bin')

      const localAgentTeamsEnv: Record<string, string> = {
        PATH: `/agent-teams-shim:${seededWithoutMount}`
      }
      restoreLauncherInheritedPath(localAgentTeamsEnv, 'linux')
      expect(localAgentTeamsEnv.PATH).toBe('/agent-teams-shim:/usr/local/bin:/usr/bin:/bin')

      // If the launcher PATH contained only the AppImage mount, fall back to minimal POSIX PATH.
      vi.stubEnv('PATH', `${appDir}/usr/bin`)
      vi.resetModules()
      const { restoreLauncherInheritedPath: restoreMountOnly } = await import('./path')
      vi.stubEnv('PATH', seededWithMount)
      const mountOnlyEnv: Record<string, string> = {}
      restoreMountOnly(mountOnlyEnv, 'linux')
      expect(mountOnlyEnv.PATH).toBe('/usr/bin:/bin')
    }
  )

  it('never rewrites PATH on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('Path', 'C:\\Windows\\system32')
    vi.stubEnv('PATH', undefined)
    vi.resetModules()
    const { restoreLauncherInheritedPath } = await import('./path')

    const existing: Record<string, string> = { Path: 'C:\\Orca\\bin;C:\\Windows\\system32' }
    restoreLauncherInheritedPath(existing, 'win32')
    expect(existing).toEqual({ Path: 'C:\\Orca\\bin;C:\\Windows\\system32' })

    const empty: Record<string, string> = {}
    restoreLauncherInheritedPath(empty, 'win32')
    expect(empty).toEqual({})
  })

  it.skipIf(process.platform === 'win32')(
    'captures launch PATH before patchPackagedProcessPath seeds main and keeps daemon PTY env clean',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-host-env-path-'))
      const home = join(root, 'home')
      const userData = join(root, 'userData')
      mkdirSync(home, { recursive: true })
      mkdirSync(userData, { recursive: true })

      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      vi.stubEnv('HOME', home)
      vi.stubEnv('PATH', LAUNCH_PATH)
      vi.stubEnv('APPDIR', undefined)
      vi.doMock('electron', () => ({ app: { isPackaged: true } }))

      // Load and run startup seeding BEFORE importing buildPtyHostEnv to prove capture does not rely on import order.
      vi.resetModules()
      const { patchPackagedProcessPath } = await import('../../startup/configure-process')
      patchPackagedProcessPath()

      // Main process keeps seeded paths for CLI discovery.
      expect(process.env.PATH?.split(':')).toContain(join(home, '.local/share/mise/shims'))
      expect(process.env.PATH?.split(':')).toContain(join(home, '.volta/bin'))

      const { buildPtyHostEnv } = await import('./assembly')

      const packagedEnv = buildPtyHostEnv(
        'pty-packaged',
        { HOME: home },
        {
          isPackaged: true,
          resourcesPath: '/Applications/Orca.app/Contents/Resources',
          userDataPath: userData,
          selectedCodexHomePath: null,
          agentStatusHooksEnabled: false,
          allowLocalHook: () => false
        }
      )
      expect(packagedEnv.PATH).toBe(`/Applications/Orca.app/Contents/Resources/bin:${LAUNCH_PATH}`)

      // Even without a CLI launcher dir to prepend, buildPtyHostEnv still sets PATH explicitly
      // so the daemon's own inherited seeded process.env.PATH cannot bleed into the spawned shell.
      const noCliDirEnv = buildPtyHostEnv(
        'pty-no-cli-dir',
        { HOME: home },
        {
          isPackaged: true,
          userDataPath: userData,
          selectedCodexHomePath: null,
          agentStatusHooksEnabled: false,
          allowLocalHook: () => false
        }
      )
      expect(noCliDirEnv.PATH).toBe(LAUNCH_PATH)

      const daemonEnv = createDaemonPtyEnvironment({
        sessionId: 'pty-no-cli-dir',
        cols: 80,
        rows: 24,
        cwd: home,
        env: noCliDirEnv
      })
      expect(daemonEnv.PATH).toBe(LAUNCH_PATH)
    }
  )
})
