import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DeferredLocalPtyLaunchPlan,
  createLocalPtyLaunchPlan
} from '../../providers/local-pty/local-pty-launch-plan'
import { resolveSetupRunnerShellAsync } from '../../workspace-hooks/worktree-runner-script'
import {
  isGitBashAvailableAsync,
  isGitForWindowsBashLauncherPathAsync,
  isGitForWindowsBashPath,
  readCachedGitBashAvailability,
  refreshGitBashAvailabilityAsync,
  refreshGitBashForConfiguredShell,
  resolveCachedWindowsTerminalShell,
  resolveEffectiveWindowsTerminalShellAsync,
  resolveGitBashPath,
  resolveGitBashPathAsync,
  resolveWindowsGitBashShellPathAsync,
  seedDefaultGitBashAvailability,
  setGitBashAvailabilityCacheForTests,
  warmGitBashAvailabilityCache
} from './git-bash'

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

const accessMock = vi.hoisted(() => ({
  handler: async (_path: string): Promise<void> => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    access: vi.fn((path: Parameters<typeof actual.access>[0]) => accessMock.handler(String(path)))
  }
})

const SCOOP = 'C:\\Users\\me\\scoop'
const SCOOP_BASH = `${SCOOP}\\apps\\git\\current\\bin\\bash.exe`
const DEFAULT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const WINDOWS_ENV_KEYS = [
  'ProgramFiles',
  'PROGRAMFILES',
  'ProgramW6432',
  'PROGRAMW6432',
  'ProgramFiles(x86)',
  'PROGRAMFILES(X86)',
  'LOCALAPPDATA',
  'LocalAppData',
  'GIT_INSTALL_ROOT',
  'Path',
  'PATH'
] as const

function stubWindowsEnv(programFiles = 'C:\\Program Files'): void {
  for (const key of WINDOWS_ENV_KEYS) {
    vi.stubEnv(key, key === 'ProgramFiles' || key === 'PROGRAMFILES' ? programFiles : '')
  }
}

describe('Scoop Git Bash', () => {
  it('resolves the real launcher from the shims PATH entry, never the shim', () => {
    const exists = (path: string): boolean =>
      path === SCOOP_BASH || path === `${SCOOP}\\shims\\bash.exe`
    expect(
      resolveGitBashPath({ platform: 'win32', env: { PATH: `${SCOOP}\\shims` }, exists })
    ).toBe(SCOOP_BASH)
  })

  it.each([`${SCOOP}\\apps\\git\\2.47.1`, 'D:\\Tools\\apps\\git\\current'])(
    'resolves and accepts GIT_INSTALL_ROOT %s under any Scoop root',
    async (gitInstallRoot) => {
      const bash = `${gitInstallRoot}\\bin\\bash.exe`
      expect(
        resolveGitBashPath({
          platform: 'win32',
          env: { GIT_INSTALL_ROOT: gitInstallRoot },
          exists: (path) => path === bash
        })
      ).toBe(bash)
      expect(
        await isGitForWindowsBashLauncherPathAsync(bash, { pathExists: async () => false })
      ).toBe(true)
    }
  )

  it('treats Scoop Git as Git Bash while still refusing MSYS2 bash', async () => {
    expect(isGitForWindowsBashPath(`${SCOOP}\\apps\\git\\2.47.1\\usr\\bin\\bash.exe`)).toBe(true)
    expect(isGitForWindowsBashPath('C:\\msys64\\usr\\bin\\bash.exe')).toBe(false)
    expect(
      await isGitForWindowsBashLauncherPathAsync('C:\\apps\\git\\usr\\bin\\bash.exe', {
        pathExists: async () => false
      })
    ).toBe(false)
  })
})

describe('Git Bash async discovery and cache', () => {
  const originalPlatform = process.platform

  beforeEach(() => {
    accessMock.handler = async () => {
      throw fsError('ENOENT')
    }
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    setGitBashAvailabilityCacheForTests(null)
    vi.unstubAllEnvs()
  })

  it('never launches a cached Git Bash that was removed or moved', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    stubWindowsEnv()
    const existing = new Set<string>()
    accessMock.handler = async (path) => {
      if (!existing.has(path)) {
        throw fsError('ENOENT')
      }
    }

    seedDefaultGitBashAvailability(DEFAULT_BASH)
    const plan = createLocalPtyLaunchPlan(
      { cols: 80, rows: 24, shellOverride: 'git-bash' },
      () => ({})
    )
    expect(plan).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    if (plan instanceof DeferredLocalPtyLaunchPlan) {
      expect(plan.finish(await plan.pending).shellPath).not.toMatch(/bash/i)
    }

    seedDefaultGitBashAvailability(DEFAULT_BASH)
    expect(await resolveEffectiveWindowsTerminalShellAsync('git-bash')).toBe('powershell.exe')
    expect(readCachedGitBashAvailability()).toBe(false)

    seedDefaultGitBashAvailability(DEFAULT_BASH)
    vi.stubEnv('GIT_INSTALL_ROOT', `${SCOOP}\\apps\\git\\current`)
    existing.add(SCOOP_BASH)
    expect(await resolveGitBashPathAsync()).toBe(SCOOP_BASH)
  })

  it('gives setup, quoting and spawn the same shell before and after a refresh finds Git Bash', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    stubWindowsEnv()
    accessMock.handler = async (path) => {
      if (path !== DEFAULT_BASH) {
        throw fsError('ENOENT')
      }
    }
    const settings = { terminalWindowsShell: 'git-bash' }
    const decisions = async () => ({
      setup: (await resolveSetupRunnerShellAsync(settings, 'win32'))?.family,
      quoted: resolveCachedWindowsTerminalShell('git-bash'),
      spawned: await resolveEffectiveWindowsTerminalShellAsync('git-bash')
    })

    seedDefaultGitBashAvailability(null)
    expect(await decisions()).toEqual({
      setup: 'cmd',
      quoted: 'powershell.exe',
      spawned: 'powershell.exe'
    })
    await refreshGitBashForConfiguredShell('git-bash')
    expect(await decisions()).toEqual({ setup: 'posix', quoted: 'git-bash', spawned: 'git-bash' })
  })

  it('fresh capability checks reflect immediate install and removal and update the unified cache', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    stubWindowsEnv()
    let installed = false
    accessMock.handler = async (path) => {
      if (!installed || path !== DEFAULT_BASH) {
        throw fsError('ENOENT')
      }
    }

    expect(await resolveGitBashPathAsync()).toBeNull()
    expect(readCachedGitBashAvailability()).toBe(false)

    // Immediate install within the 30s TTL must not be hidden by the warm cache.
    installed = true
    expect(await refreshGitBashAvailabilityAsync()).toBe(true)
    expect(await resolveGitBashPathAsync()).toBe(DEFAULT_BASH)
    expect(readCachedGitBashAvailability()).toBe(true)

    // Immediate uninstall within the 30s TTL must also clear the cached path.
    installed = false
    expect(await refreshGitBashAvailabilityAsync()).toBe(false)
    expect(await resolveGitBashPathAsync()).toBeNull()
    expect(readCachedGitBashAvailability()).toBe(false)
  })

  it('prevents a slow stale warm probe from overwriting a newer fresh refresh', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    stubWindowsEnv()
    let releaseStaleProbe!: () => void
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleProbe = resolve
    })
    let installed = false
    accessMock.handler = async (path) => {
      if (!installed) {
        await staleGate
        throw fsError('ENOENT')
      }
      if (path !== DEFAULT_BASH) {
        throw fsError('ENOENT')
      }
    }

    const staleWarm = warmGitBashAvailabilityCache()
    installed = true
    expect(await refreshGitBashAvailabilityAsync()).toBe(true)

    releaseStaleProbe()
    expect(await staleWarm).toBe(false)
    expect(await resolveGitBashPathAsync()).toBe(DEFAULT_BASH)
    expect(await isGitBashAvailableAsync()).toBe(true)
  })

  it('preserves explicit, extensionless, usr/bin, stale, and foreign-path semantics asynchronously', async () => {
    const existing = new Set([DEFAULT_BASH, 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'])
    const options = {
      platform: 'win32' as const,
      env: { ProgramFiles: 'C:\\Program Files' },
      pathExists: async (candidate: string) => existing.has(candidate)
    }

    expect(await resolveWindowsGitBashShellPathAsync('git-bash', options)).toBe(DEFAULT_BASH)
    expect(await resolveWindowsGitBashShellPathAsync('bash', options)).toBe(DEFAULT_BASH)
    expect(
      await resolveWindowsGitBashShellPathAsync('C:\\Program Files\\Git\\bin\\bash', options)
    ).toBe(DEFAULT_BASH)
    expect(
      await resolveWindowsGitBashShellPathAsync(
        'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
        options
      )
    ).toBe('C:\\Program Files\\Git\\usr\\bin\\bash.exe')
    expect(
      await resolveWindowsGitBashShellPathAsync('D:\\Missing\\Git\\bin\\bash.exe', options)
    ).toBeNull()
    expect(
      await resolveWindowsGitBashShellPathAsync('C:\\Windows\\System32\\bash.exe', options)
    ).toBeNull()
    expect(
      await resolveWindowsGitBashShellPathAsync('C:\\msys64\\usr\\bin\\bash.exe', options)
    ).toBeNull()
    expect(await resolveWindowsGitBashShellPathAsync('wsl.exe', options)).toBeNull()
  })

  it('checks custom launcher markers in order and evicts the oldest memo entry past 64 roots', async () => {
    const validRoots = new Set<string>(['D:\\Custom0\\bin\\bash.exe'])
    const markerFiles = (rootIndex: number): Set<string> =>
      new Set([
        `D:\\Custom${rootIndex}\\usr\\bin\\bash.exe`,
        `D:\\Custom${rootIndex}\\cmd\\git.exe`,
        `D:\\Custom${rootIndex}\\git-bash.exe`
      ])
    const existing = new Set<string>(markerFiles(0))
    accessMock.handler = async (path) => {
      if (!existing.has(path)) {
        throw fsError('ENOENT')
      }
    }

    expect(await isGitForWindowsBashLauncherPathAsync('D:\\Custom0\\bin\\bash.exe')).toBe(true)
    expect(await isGitForWindowsBashLauncherPathAsync('D:\\Custom0\\usr\\bin\\bash.exe')).toBe(
      false
    )

    // Remove root 0 markers; warm memo keeps true until 64 newer roots evict it.
    existing.clear()
    expect(await isGitForWindowsBashLauncherPathAsync('D:\\Custom0\\bin\\bash.exe')).toBe(true)
    for (let i = 1; i <= 64; i += 1) {
      validRoots.add(`D:\\Custom${i}\\bin\\bash.exe`)
      expect(await isGitForWindowsBashLauncherPathAsync(`D:\\Custom${i}\\bin\\bash.exe`)).toBe(
        false
      )
    }
    expect(await isGitForWindowsBashLauncherPathAsync('D:\\Custom0\\bin\\bash.exe')).toBe(false)
  })

  it('does not memoize transient marker access errors, while memoizing ENOTDIR', async () => {
    const root = 'D:\\TransientRoot'
    const markers = new Set([
      `${root}\\usr\\bin\\bash.exe`,
      `${root}\\cmd\\git.exe`,
      `${root}\\git-bash.exe`
    ])
    let transientError: string | null = 'EACCES'
    let calls = 0
    accessMock.handler = async (path) => {
      calls += 1
      if (transientError !== null && path === `${root}\\cmd\\git.exe`) {
        throw fsError(transientError)
      }
      if (!markers.has(path)) {
        throw fsError('ENOTDIR')
      }
    }

    expect(await isGitForWindowsBashLauncherPathAsync(`${root}\\bin\\bash.exe`)).toBe(false)
    transientError = null
    expect(await isGitForWindowsBashLauncherPathAsync(`${root}\\bin\\bash.exe`)).toBe(true)
    const callsAfterSuccess = calls
    expect(await isGitForWindowsBashLauncherPathAsync(`${root}\\bin\\bash.exe`)).toBe(true)
    expect(calls).toBe(callsAfterSuccess)

    const missingLauncher = 'D:\\NotDirRoot\\bin\\bash.exe'
    expect(await isGitForWindowsBashLauncherPathAsync(missingLauncher)).toBe(false)
    const callsAfterMissing = calls
    expect(await isGitForWindowsBashLauncherPathAsync(missingLauncher)).toBe(false)
    expect(calls).toBe(callsAfterMissing)
  })

  it('defers Windows local PTY Git Bash resolution and resolves setup runner shells asynchronously', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    stubWindowsEnv()
    let installed = true
    accessMock.handler = async (path) => {
      if (!installed || path !== DEFAULT_BASH) {
        throw fsError('ENOENT')
      }
    }

    const gitBashPlan = createLocalPtyLaunchPlan(
      { cols: 80, rows: 24, shellOverride: 'git-bash' },
      () => ({})
    )
    expect(gitBashPlan).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    if (gitBashPlan instanceof DeferredLocalPtyLaunchPlan) {
      expect(gitBashPlan.finish(await gitBashPlan.pending).shellPath).toBe(DEFAULT_BASH)
    }

    const cmdPlan = createLocalPtyLaunchPlan(
      { cols: 80, rows: 24, shellOverride: 'cmd.exe' },
      () => ({})
    )
    expect(cmdPlan).not.toBeInstanceOf(DeferredLocalPtyLaunchPlan)

    expect(
      await resolveSetupRunnerShellAsync({ terminalWindowsShell: 'git-bash' }, 'win32')
    ).toEqual({ family: 'posix' })
    expect(
      await resolveSetupRunnerShellAsync({ terminalWindowsShell: 'wsl.exe' }, 'win32')
    ).toEqual({ family: 'cmd' })
    expect(
      await resolveSetupRunnerShellAsync({ terminalWindowsShell: 'git-bash' }, 'linux')
    ).toBeUndefined()

    installed = false
    setGitBashAvailabilityCacheForTests(null)
    const fallbackPlan = createLocalPtyLaunchPlan(
      { cols: 80, rows: 24, shellOverride: 'git-bash' },
      () => ({})
    )
    expect(fallbackPlan).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    if (fallbackPlan instanceof DeferredLocalPtyLaunchPlan) {
      const resolved = await fallbackPlan.pending
      expect(resolved).toBeNull()
      const finished = fallbackPlan.finish(resolved)
      expect(finished.windowsFallbackAttempts.length).toBeGreaterThan(0)
      expect(finished.shellPath).toMatch(/(?:powershell|pwsh|cmd)\.exe$/i)
    }
  })
})
