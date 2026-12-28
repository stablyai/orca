import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DeferredLocalPtyLaunchPlan,
  createLocalPtyLaunchPlan
} from '../../providers/local-pty/local-pty-launch-plan'
import {
  isGitBashAvailableAsync,
  isGitForWindowsBashLauncherPathAsync,
  isGitForWindowsBashPath,
  readCachedGitBashAvailability,
  refreshGitBashAvailabilityAsync,
  resolveEffectiveWindowsTerminalShellAsync,
  resolveGitBashPathAsync,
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
})
