// Perf contract for #57994: Windows main-side Git Bash and PowerShell discovery must never
// call sync existsSync on main and must perform O(1) async FS work across concurrent/repeated
// reads via single-flight caching and bounded launcher memoization. Fails if reverted to sync
// or uncached disk walks.
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsSpies = vi.hoisted(() => ({
  existsSync: vi.fn((_path: string) => false),
  access: vi.fn(async (_path: string): Promise<void> => {
    throw new Error('ENOENT')
  }),
  readdir: vi.fn(async (_dir: string): Promise<string[]> => []),
  stat: vi.fn(async (_path: string): Promise<{ isFile: () => boolean; size: number }> => {
    throw new Error('ENOENT')
  }),
  readlink: vi.fn(async (_path: string): Promise<string> => {
    throw new Error('ENOENT')
  })
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>()
  return {
    ...actual,
    existsSync: (...args: Parameters<typeof actual.existsSync>) =>
      fsSpies.existsSync(String(args[0]))
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    access: (...args: Parameters<typeof actual.access>) => fsSpies.access(String(args[0])),
    readdir: (...args: Parameters<typeof actual.readdir>) => fsSpies.readdir(String(args[0])),
    stat: (...args: Parameters<typeof actual.stat>) => fsSpies.stat(String(args[0])),
    readlink: (...args: Parameters<typeof actual.readlink>) => fsSpies.readlink(String(args[0]))
  }
})

vi.mock('../../wsl/discovery/wsl-availability', () => ({
  isWslAvailableAsync: vi.fn(async () => false)
}))

vi.mock('../../windows/windows-native-registry', () => ({
  WINDOWS_REG_SZ: 'REG_SZ',
  WINDOWS_REG_EXPAND_SZ: 'REG_EXPAND_SZ',
  loadWindowsNativeRegistry: () => {
    throw new Error('native registry unavailable in test')
  }
}))

import { isWindowsShellAloneInJob } from '../../providers/foreground/windows/shell-alone-in-job'
import {
  DeferredLocalPtyLaunchPlan,
  createLocalPtyLaunchPlan
} from '../../providers/local-pty/local-pty-launch-plan'
import { getLocalPtyProfiles } from '../../providers/local-pty/local-pty-session-operations'
import {
  findWindowsPwshAsync,
  isWindowsPwshInstalledAsync,
  resolveWindowsPowerShellLaunchAsync
} from '../../providers/shell-launch/windows/powershell-launch-async'
import { HOST_CAPABILITY_METHODS } from '../../runtime/rpc/methods/host-management/host-capabilities'
import { resolveSetupRunnerShellAsync } from '../../workspace-hooks/worktree-runner-script'
import {
  isGitBashAvailableAsync,
  isGitForWindowsBashLauncherPathAsync,
  readCachedGitBashAvailability,
  refreshGitBashAvailabilityAsync,
  refreshGitBashForConfiguredShell,
  resolveGitBashPathAsync,
  setGitBashAvailabilityCacheForTests
} from './git-bash'

const DEFAULT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const CUSTOM_BASH = 'D:\\CustomGit\\bin\\bash.exe'
const CUSTOM_MARKERS = new Set([
  'D:\\CustomGit\\usr\\bin\\bash.exe',
  'D:\\CustomGit\\cmd\\git.exe',
  'D:\\CustomGit\\git-bash.exe'
])
const PWSH_ROOT = 'C:\\Program Files\\PowerShell'
const PWSH_EXE = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const TEST_USER_PROFILE = 'C:\\Users\\orca-test'
const WINDOWS_ENV_STUBS: Record<string, string> = {
  ProgramFiles: 'C:\\Program Files',
  PROGRAMFILES: 'C:\\Program Files',
  ProgramW6432: '',
  PROGRAMW6432: '',
  'ProgramFiles(x86)': '',
  'PROGRAMFILES(X86)': '',
  LOCALAPPDATA: '',
  LocalAppData: '',
  USERPROFILE: TEST_USER_PROFILE,
  UserProfile: TEST_USER_PROFILE,
  GIT_INSTALL_ROOT: '',
  Path: '',
  PATH: ''
}

const originalPlatform = process.platform
let nextTestClockMs = Date.parse('2026-12-16T00:00:00.000Z')

describe('Windows shell discovery operation-count contract (#57994)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // Advance past any prior test's 30s cache TTL monotonically without a test-only reset export.
    nextTestClockMs += 60_000
    vi.setSystemTime(nextTestClockMs)
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    for (const [key, value] of Object.entries(WINDOWS_ENV_STUBS)) {
      vi.stubEnv(key, value)
    }
    setGitBashAvailabilityCacheForTests(null)
    fsSpies.existsSync.mockClear()
    fsSpies.access.mockReset()
    fsSpies.readdir.mockReset()
    fsSpies.stat.mockReset()
    fsSpies.readlink.mockReset()
    fsSpies.access.mockImplementation(async (path) => {
      if (path !== DEFAULT_BASH && !CUSTOM_MARKERS.has(path)) {
        throw new Error('ENOENT')
      }
    })
    fsSpies.readdir.mockImplementation(async (dir) => (dir === PWSH_ROOT ? ['7'] : []))
    fsSpies.stat.mockImplementation(async (path) => {
      if (path === PWSH_EXE) {
        return { isFile: () => true, size: 1024 }
      }
      throw new Error('ENOENT')
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    setGitBashAvailabilityCacheForTests(null)
    vi.unstubAllEnvs()
  })

  it('shares one discovery walk with the setup runner and refreshes on the next request', async () => {
    const settings = { terminalWindowsShell: 'git-bash' }
    const prepare = async () => {
      const gitBashProbe = await refreshGitBashForConfiguredShell(settings.terminalWindowsShell)
      return resolveSetupRunnerShellAsync(settings, 'win32', { gitBashProbe })
    }
    expect(await Promise.all([prepare(), prepare()])).toEqual([
      { family: 'posix' },
      { family: 'posix' }
    ])
    expect(fsSpies.access).toHaveBeenCalledTimes(1)
    fsSpies.access.mockRejectedValue(new Error('ENOENT'))
    expect(await prepare()).toEqual({ family: 'cmd' })
    fsSpies.access.mockResolvedValue(undefined)
    expect(await prepare()).toEqual({ family: 'posix' })
  })

  it.each([10, 100])(
    'performs 0 sync existsSync and O(1) async access across %i concurrent/warm Git Bash reads',
    async (count) => {
      // Cold burst joins a single in-flight scan (1 access call on first matching candidate).
      const cold = await Promise.all(Array.from({ length: count }, () => resolveGitBashPathAsync()))
      expect(cold).toEqual(Array(count).fill(DEFAULT_BASH))
      expect(fsSpies.access).toHaveBeenCalledTimes(1)

      // A concurrent warm burst shares one fresh search, so no launch uses a removed Git Bash.
      fsSpies.access.mockClear()
      const warm = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          index % 2 === 0 ? resolveGitBashPathAsync() : isGitBashAvailableAsync()
        )
      )
      expect(warm.every(Boolean)).toBe(true)
      expect(fsSpies.access).toHaveBeenCalledTimes(1)

      // Polled reads stay on the cache.
      fsSpies.access.mockClear()
      for (let i = 0; i < count; i += 1) {
        expect(readCachedGitBashAvailability()).toBe(true)
      }
      expect(fsSpies.access).toHaveBeenCalledTimes(0)

      // Profiles, spawn and setup each search once, with 0 sync existsSync calls.
      const profiles = await getLocalPtyProfiles()
      expect(profiles.some((profile) => profile.path === DEFAULT_BASH)).toBe(true)
      const deferred = createLocalPtyLaunchPlan(
        { cols: 80, rows: 24, cwd: process.cwd(), shellOverride: 'git-bash' },
        () => ({})
      )
      expect(deferred).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
      if (deferred instanceof DeferredLocalPtyLaunchPlan) {
        expect(deferred.finish(await deferred.pending).shellPath).toBe(DEFAULT_BASH)
      }
      expect(
        await resolveSetupRunnerShellAsync({ terminalWindowsShell: 'git-bash' }, 'win32')
      ).toEqual({ family: 'posix' })
      expect(fsSpies.access).toHaveBeenCalledTimes(3)

      fsSpies.access.mockClear()
      // Explicit IPC/RPC fresh checks join concurrent callers into 1 scan regardless of N.
      const gitBashCapability = HOST_CAPABILITY_METHODS.find(
        (method) => method.name === 'host.gitBash.isAvailable'
      )!
      const refreshed = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          index % 2 === 0
            ? refreshGitBashAvailabilityAsync()
            : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host.gitBash.isAvailable ignores its handler context.
              gitBashCapability.handler(undefined as never, {} as never)
        )
      )
      expect(refreshed).toEqual(Array(count).fill(true))
      expect(fsSpies.access).toHaveBeenCalledTimes(1)
      expect(fsSpies.existsSync).toHaveBeenCalledTimes(0)
    }
  )

  it.each([10, 100])(
    'keeps foreground launcher checks at 0 FS on fast paths and O(1) memoized access across %i polls',
    async (count) => {
      const twoBashRows = [
        { pid: 100, ppid: 1, name: 'bash.exe', creationTimeMs: 1 },
        { pid: 101, ppid: 100, name: 'bash.exe', creationTimeMs: 2 }
      ]
      const twoJob = new Set([100, 101])

      // Lexical fast path and job-size-1 fast path perform 0 access calls.
      for (let i = 0; i < count; i += 1) {
        expect(
          await isWindowsShellAloneInJob(100, DEFAULT_BASH, twoJob, async () => twoBashRows)
        ).toBe(true)
        expect(
          await isWindowsShellAloneInJob(
            100,
            CUSTOM_BASH,
            new Set([100]),
            async () => [],
            undefined,
            true
          )
        ).toBe(true)
      }
      expect(fsSpies.access).toHaveBeenCalledTimes(0)

      // Custom root cold concurrent burst + repeated warm polls perform 3 marker checks total.
      const concurrent = await Promise.all(
        Array.from({ length: count }, () =>
          isWindowsShellAloneInJob(100, CUSTOM_BASH, twoJob, async () => twoBashRows)
        )
      )
      expect(concurrent).toEqual(Array(count).fill(true))
      expect(fsSpies.access).toHaveBeenCalledTimes(3)

      fsSpies.access.mockClear()
      for (let i = 0; i < count; i += 1) {
        expect(await isGitForWindowsBashLauncherPathAsync(CUSTOM_BASH)).toBe(true)
      }
      expect(fsSpies.access).toHaveBeenCalledTimes(0)
      expect(fsSpies.existsSync).toHaveBeenCalledTimes(0)
    }
  )

  it.each([10, 100])(
    'shares one 30s single-flight pwsh discovery across %i concurrent and warm reads',
    async (count) => {
      const cold = await Promise.all(Array.from({ length: count }, () => findWindowsPwshAsync()))
      expect(cold).toEqual(Array(count).fill(PWSH_EXE))
      expect(fsSpies.readdir).toHaveBeenCalledTimes(1)
      expect(fsSpies.stat).toHaveBeenCalledTimes(1)

      fsSpies.readdir.mockClear()
      fsSpies.stat.mockClear()
      const warm = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          index % 2 === 0
            ? findWindowsPwshAsync()
            : resolveWindowsPowerShellLaunchAsync('powershell.exe', 'auto')
        )
      )
      expect(warm).toEqual(Array(count).fill(PWSH_EXE))
      expect(fsSpies.readdir).toHaveBeenCalledTimes(0)
      expect(fsSpies.stat).toHaveBeenCalledTimes(0)

      // Explicit IPC/RPC fresh capability checks join concurrent callers into 1 scan regardless of N.
      const pwshCapability = HOST_CAPABILITY_METHODS.find(
        (method) => method.name === 'host.pwsh.isAvailable'
      )!
      const refreshed = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          index % 2 === 0
            ? isWindowsPwshInstalledAsync()
            : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host.pwsh.isAvailable ignores its handler context.
              pwshCapability.handler(undefined as never, {} as never)
        )
      )
      expect(refreshed).toEqual(Array(count).fill(true))
      expect(fsSpies.readdir).toHaveBeenCalledTimes(1)
      expect(fsSpies.stat).toHaveBeenCalledTimes(1)

      // Expiring the 30s TTL re-scans once for a new burst.
      fsSpies.readdir.mockClear()
      fsSpies.stat.mockClear()
      vi.advanceTimersByTime(30_000)
      const afterTtl = await Promise.all(
        Array.from({ length: count }, () => findWindowsPwshAsync())
      )
      expect(afterTtl).toEqual(Array(count).fill(PWSH_EXE))
      expect(fsSpies.readdir).toHaveBeenCalledTimes(1)
      expect(fsSpies.stat).toHaveBeenCalledTimes(1)
      expect(fsSpies.existsSync).toHaveBeenCalledTimes(0)
    }
  )
})
