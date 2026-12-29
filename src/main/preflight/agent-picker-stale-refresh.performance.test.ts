// Guards #67554 / STA-27749: reopening the local agent picker after 30 s must not spawn login
// shells, Windows registry PATH refreshes, reg.exe Codex lookups, or wsl.exe probes, and must
// coalesce across windows while preserving newly installed CLI detection (#66677).
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => {
  const runProcessCalls: { program: string; args: readonly string[] }[] = []
  return {
    spawnProcessCalls: 0,
    shellProbesToFail: 0,
    shellPath: '',
    failRegExe: false,
    runProcessCalls,
    nativeRegistryReads: 0,
    windowsRegistryPath: 'C:\\Windows\\System32',
    captureShellCalls: 0
  }
})

vi.mock('@orca/process-host', () => ({
  spawnProcess: vi.fn(() => {
    mockState.spawnProcessCalls += 1
    const fail = mockState.shellProbesToFail > 0
    mockState.shellProbesToFail -= fail ? 1 : 0
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      kill: vi.fn(),
      pid: 42_000 + mockState.spawnProcessCalls
    })
    queueMicrotask(() => {
      // The real 'close' event follows the last stdout chunk.
      child.stdout.once('end', () => child.emit('close', fail ? 1 : 0))
      child.stdout.end(
        fail
          ? ''
          : `__ORCA_SHELL_PATH__${mockState.shellPath || process.env.PATH}__ORCA_SHELL_PATH__`
      )
    })
    return child
  }),
  runProcess: vi.fn(async (spec: { program: string; args?: readonly string[] }) => {
    mockState.runProcessCalls.push({ program: spec.program, args: spec.args ?? [] })
    const joined = (spec.args ?? []).join(' ')
    if (joined.includes('__ORCA_AGENT_PATH__')) {
      return {
        code: 0,
        signal: null,
        stdout: '__ORCA_AGENT_PATH__claude\t/usr/local/bin/claude\n',
        stderr: '',
        timedOut: false
      }
    }
    const nonceMatch = /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(joined)
    if (nonceMatch) {
      const nonce = nonceMatch[1]
      return {
        code: 0,
        signal: null,
        stdout: `__ORCA_WSL_CAPTURE_BEGIN_${nonce}__/usr/local/bin:/usr/bin\0/home/test\0/usr/bin/env__ORCA_WSL_CAPTURE_END_${nonce}__`,
        stderr: '',
        timedOut: false
      }
    }
    if (mockState.failRegExe && spec.program.toLowerCase().endsWith('reg.exe')) {
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'ERROR: Access is denied.',
        timedOut: false
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false
    }
  })
}))

vi.mock('../pty/environment/windows-path-registry-reader', () => ({
  invalidateWindowsEnvironmentRegistryCache: vi.fn(),
  readWindowsPathRegistry: vi.fn(() => {
    mockState.nativeRegistryReads += 1
    return [
      { failed: false, value: mockState.windowsRegistryPath },
      { failed: false, value: null }
    ]
  })
}))

vi.mock('../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  captureHostShellEnvironment: vi.fn(async (fn?: () => Promise<unknown>) => {
    mockState.captureShellCalls += 1
    return fn ? fn() : undefined
  })
}))

vi.mock('../command-path/command-path-directory-worker-client', () => ({
  readDetectionDirectoryViaWorker: vi.fn(async () => null)
}))

import {
  _resetHydrateShellPathCache,
  hydrateShellPath
} from '../shell-environment/hydrate-shell-path'
import { invalidatePersistedWindowsPathCache } from '../pty/environment/windows-environment-path'
import { runAsWslExecUserAct } from '../wsl/discovery/wsl-background-exec-gate'
import { invalidateWslGuestEnvironment } from '../wsl/execution/wsl-guest-environment'
import { resetCodexAppDiscoveryCachesForTests } from '../../shared/shell/command-resolution/codex-app-launcher'
import { beginExplicitNativeAgentRefresh } from './background-agent-revalidation'
import * as installedAgentDetection from './installed-agent-detection'
import {
  detectAgentsOnHost,
  HOST_DEFAULT_AGENT_DETECTION,
  refreshAgentsOnHost
} from './workspace-agent-detection'

const originalPlatform = process.platform
const originalPath = process.env.PATH
const originalWinPath = process.env.Path
const originalShell = process.env.SHELL
const originalHome = process.env.HOME
const originalUserProfile = process.env.USERPROFILE
const originalLocalAppData = process.env.LOCALAPPDATA
const originalPathExt = process.env.PATHEXT

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

describe('passive stale local agent inventory revalidation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    mockState.spawnProcessCalls = 0
    mockState.shellProbesToFail = 0
    mockState.shellPath = ''
    mockState.failRegExe = false
    mockState.runProcessCalls.length = 0
    mockState.nativeRegistryReads = 0
    mockState.windowsRegistryPath = 'C:\\Windows\\System32'
    mockState.captureShellCalls = 0
    _resetHydrateShellPathCache()
    invalidatePersistedWindowsPathCache()
    invalidateWslGuestEnvironment(undefined, true)
    resetCodexAppDiscoveryCachesForTests()
    beginExplicitNativeAgentRefresh()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    restoreEnv('PATH', originalPath)
    restoreEnv('Path', originalWinPath)
    restoreEnv('SHELL', originalShell)
    restoreEnv('HOME', originalHome)
    restoreEnv('USERPROFILE', originalUserProfile)
    restoreEnv('LOCALAPPDATA', originalLocalAppData)
    restoreEnv('PATHEXT', originalPathExt)
  })

  it.skipIf(originalPlatform === 'win32')(
    'spawns 0 login shells across 10 passive reopens, coalesces across windows, and still detects new PATH and install-dir CLIs on POSIX',
    async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      process.env.SHELL = '/bin/bash'
      const tempRoot = await mkdtemp(path.join(tmpdir(), 'orca-agent-reval-'))
      const tempBin = path.join(tempRoot, 'bin')
      const tempHome = path.join(tempRoot, 'home')
      const tempLocalBin = path.join(tempHome, '.local', 'bin')
      await mkdir(tempBin, { recursive: true })
      await mkdir(tempLocalBin, { recursive: true })
      process.env.PATH = tempBin
      process.env.HOME = tempHome

      try {
        // Cold initial detection hydrates shell PATH once.
        const initial = await detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION)
        expect(mockState.spawnProcessCalls).toBe(1)
        expect(initial).not.toContain('qwen-code')
        expect(initial).not.toContain('kimi')

        mockState.spawnProcessCalls = 0
        mockState.captureShellCalls = 0
        // 10 unchanged passive menu reopens over 10 minutes (past 30 s cooldown each time).
        for (let i = 0; i < 10; i += 1) {
          vi.advanceTimersByTime(60_000)
          await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          })
        }
        expect(mockState.spawnProcessCalls).toBe(0)
        expect(mockState.captureShellCalls).toBe(0)

        // 2 concurrent windows opening the menu simultaneously share one local scan and 0 login shells.
        const detectSpy = vi.spyOn(installedAgentDetection, 'detectInstalledAgents')
        vi.advanceTimersByTime(60_000)
        await Promise.all([
          refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          }),
          refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          })
        ])
        expect(mockState.spawnProcessCalls).toBe(0)
        expect(mockState.captureShellCalls).toBe(0)
        expect(detectSpy).toHaveBeenCalledTimes(1)

        // A second window opening 5 s later reuses main's fresh passive cache (0 extra scans).
        vi.advanceTimersByTime(5_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: initial
        })
        expect(detectSpy).toHaveBeenCalledTimes(1)

        // Newly installed CLI in an already-hydrated PATH dir is detected with 0 login-shell probes and 1 env capture (#66677).
        await writeFile(path.join(tempBin, 'qwen'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
        vi.advanceTimersByTime(60_000)
        const afterPathInstall = await refreshAgentsOnHost(
          HOST_DEFAULT_AGENT_DETECTION,
          undefined,
          false,
          { previousAgents: initial }
        )
        expect(afterPathInstall.agents).toContain('qwen-code')
        expect(mockState.spawnProcessCalls).toBe(0)
        expect(mockState.captureShellCalls).toBe(1)

        // Dedup: another stale window hitting the fresh cache within 15 s does not double-notify.
        vi.advanceTimersByTime(5_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: initial
        })
        expect(mockState.captureShellCalls).toBe(1)

        // Newly installed CLI in a known install dir (~/.local/bin) is also detected with 0 login-shell probes.
        await writeFile(path.join(tempLocalBin, 'kimi'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
        vi.advanceTimersByTime(60_000)
        const afterInstallDirInstall = await refreshAgentsOnHost(
          HOST_DEFAULT_AGENT_DETECTION,
          undefined,
          false,
          { previousAgents: afterPathInstall.agents }
        )
        expect(afterInstallDirInstall.agents).toContain('kimi')
        expect(mockState.spawnProcessCalls).toBe(0)
        expect(mockState.captureShellCalls).toBe(2)

        // Cache-hit notify: an up-to-date window seeds cache without notifying, then a stale window hitting cache notifies once.
        vi.advanceTimersByTime(60_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: afterInstallDirInstall.agents
        })
        expect(mockState.captureShellCalls).toBe(2)
        vi.advanceTimersByTime(5_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: initial
        })
        expect(mockState.captureShellCalls).toBe(3)
        vi.advanceTimersByTime(1_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: initial
        })
        expect(mockState.captureShellCalls).toBe(3)

        // Concurrent join notify: an up-to-date starter + stale joiner share one scan and trigger one env capture.
        detectSpy.mockClear()
        vi.advanceTimersByTime(60_000)
        await Promise.all([
          refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: afterInstallDirInstall.agents
          }),
          refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          })
        ])
        expect(detectSpy).toHaveBeenCalledTimes(1)
        expect(mockState.captureShellCalls).toBe(4)

        // Explicit manual Refresh still forces a fresh login-shell probe.
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, true)
        expect(mockState.spawnProcessCalls).toBe(1)
      } finally {
        await rm(tempRoot, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(originalPlatform === 'win32')(
    'retries a failed login-shell read once on the next passive reopen, then reuses it (#9011)',
    async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      process.env.SHELL = '/bin/bash'
      const tempRoot = await mkdtemp(path.join(tmpdir(), 'orca-agent-retry-'))
      const profileBin = path.join(tempRoot, 'profile-bin')
      await mkdir(profileBin)
      await writeFile(path.join(profileBin, 'qwen'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      process.env.PATH = path.join(tempRoot, 'seeded-bin')
      process.env.HOME = tempRoot
      mockState.shellPath = profileBin
      mockState.shellProbesToFail = 1

      try {
        const initial = await detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION)
        expect(initial).not.toContain('qwen-code')
        expect(mockState.spawnProcessCalls).toBe(1)

        vi.advanceTimersByTime(60_000)
        const [reopened, unforced] = await Promise.all([
          refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          }),
          hydrateShellPath()
        ])
        expect(reopened.agents).toContain('qwen-code')
        // Launch checks must not wait for the retry.
        expect(unforced.failureReason).toBe('empty_path')
        expect(mockState.spawnProcessCalls).toBe(2)

        vi.advanceTimersByTime(60_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: reopened.agents
        })
        expect(mockState.spawnProcessCalls).toBe(2)
      } finally {
        await rm(tempRoot, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(originalPlatform === 'win32')(
    'starts 1 more login shell across 3 passive reopens when every login-shell read fails',
    async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' })
      process.env.SHELL = '/bin/bash'
      mockState.shellProbesToFail = Infinity
      const tempRoot = await mkdtemp(path.join(tmpdir(), 'orca-agent-failing-'))
      process.env.PATH = path.join(tempRoot, 'bin')
      process.env.HOME = tempRoot

      try {
        const initial = await detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION)
        expect(mockState.spawnProcessCalls).toBe(1)

        for (let i = 0; i < 3; i += 1) {
          vi.advanceTimersByTime(60_000)
          await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
            previousAgents: initial
          })
        }
        expect(mockState.spawnProcessCalls).toBe(2)
      } finally {
        await rm(tempRoot, { recursive: true, force: true })
      }
    }
  )

  it('triggers 0 Windows registry PATH refreshes and 0 reg.exe spawns across 10 passive reopens while healing after WM_SETTINGCHANGE and explicit Refresh', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const tempRoot = await mkdtemp(path.join(tmpdir(), 'orca-win-reval-'))
    const tempWinBin = path.join(tempRoot, 'reg-bin')
    const tempNewWinBin = path.join(tempRoot, 'reg-bin-new')
    const tempHome = path.join(tempRoot, 'home')
    await mkdir(tempWinBin, { recursive: true })
    await mkdir(tempNewWinBin, { recursive: true })
    await mkdir(tempHome, { recursive: true })
    mockState.windowsRegistryPath = tempWinBin
    process.env.PATH = ''
    delete process.env.Path
    process.env.PATHEXT = '.exe;.cmd;.bat;.com'
    process.env.HOME = tempHome
    process.env.USERPROFILE = tempHome
    process.env.LOCALAPPDATA = path.join(tempHome, 'AppData', 'Local')

    try {
      // Confirm our spy observes Windows Codex app-dir reg.exe probes during cold detection, including failures.
      mockState.failRegExe = true
      const initial = await detectAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION)
      expect(initial).not.toContain('qwen-code')
      expect(initial).not.toContain('kimi')
      expect(
        mockState.runProcessCalls.some((call) => call.program.toLowerCase().endsWith('reg.exe'))
      ).toBe(true)

      mockState.spawnProcessCalls = 0
      mockState.runProcessCalls.length = 0
      mockState.nativeRegistryReads = 0

      for (let i = 0; i < 10; i += 1) {
        vi.advanceTimersByTime(60_000)
        await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
          previousAgents: initial
        })
      }
      expect(mockState.spawnProcessCalls).toBe(0)
      expect(mockState.nativeRegistryReads).toBe(0)
      expect(mockState.runProcessCalls).toHaveLength(0)

      // Dropping a CLI into the cached persisted Windows PATH dir is detected with 0 registry reads and 0 reg.exe spawns.
      await writeFile(path.join(tempWinBin, 'qwen.exe'), '', { mode: 0o755 })
      vi.advanceTimersByTime(60_000)
      const afterInstall = await refreshAgentsOnHost(
        HOST_DEFAULT_AGENT_DETECTION,
        undefined,
        false,
        { previousAgents: initial }
      )
      expect(afterInstall.agents).toContain('qwen-code')
      expect(mockState.nativeRegistryReads).toBe(0)
      expect(mockState.runProcessCalls).toHaveLength(0)

      // After WM_SETTINGCHANGE invalidates the persisted Windows PATH cache, passive revalidation heals with 1 read and sees a new PATH dir.
      await writeFile(path.join(tempNewWinBin, 'kimi.exe'), '', { mode: 0o755 })
      mockState.windowsRegistryPath = `${tempWinBin};${tempNewWinBin}`
      invalidatePersistedWindowsPathCache()
      vi.advanceTimersByTime(60_000)
      const afterSettingChange = await refreshAgentsOnHost(
        HOST_DEFAULT_AGENT_DETECTION,
        undefined,
        false,
        { previousAgents: afterInstall.agents }
      )
      expect(afterSettingChange.agents).toContain('qwen-code')
      expect(afterSettingChange.agents).toContain('kimi')
      expect(mockState.nativeRegistryReads).toBe(1)
      expect(mockState.runProcessCalls).toHaveLength(0)

      // Subsequent passive reopen after healing stays at 0 registry reads.
      vi.advanceTimersByTime(60_000)
      await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, false, {
        previousAgents: afterSettingChange.agents
      })
      expect(mockState.nativeRegistryReads).toBe(1)
      expect(mockState.runProcessCalls).toHaveLength(0)

      // Two back-to-back explicit manual Refreshes with a warm cache each force a fresh Windows registry PATH read.
      mockState.nativeRegistryReads = 0
      const refreshed1 = await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, true)
      const refreshed2 = await refreshAgentsOnHost(HOST_DEFAULT_AGENT_DETECTION, undefined, true)
      expect(refreshed1.agents).toContain('qwen-code')
      expect(refreshed2.agents).toContain('kimi')
      expect(mockState.nativeRegistryReads).toBe(2)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('spawns 0 wsl.exe login or lookup processes across 10 passive reopens on WSL, while explicit Refresh still re-probes', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const wslHost = { kind: 'local' as const, context: { wslDistro: 'Ubuntu' } }

    const initial = await runAsWslExecUserAct('Ubuntu', () => detectAgentsOnHost(wslHost))
    expect(initial).toContain('claude')

    mockState.runProcessCalls.length = 0
    for (let i = 0; i < 10; i += 1) {
      vi.advanceTimersByTime(60_000)
      const revalidated = await refreshAgentsOnHost(wslHost, undefined, false, {
        previousAgents: initial
      })
      expect(revalidated.agents).toEqual(initial)
    }
    expect(mockState.runProcessCalls).toHaveLength(0)

    // Explicit Refresh still invalidates cached WSL env and re-probes inside the distro (login shell + lookup).
    await runAsWslExecUserAct('Ubuntu', () => refreshAgentsOnHost(wslHost, undefined, true))
    expect(mockState.runProcessCalls).toHaveLength(2)
    expect(mockState.runProcessCalls[0]?.args.join(' ')).toContain('__ORCA_WSL_CAPTURE_BEGIN_')
    expect(mockState.runProcessCalls[1]?.args.join(' ')).toContain('PATH=/usr/local/bin:/usr/bin')
    expect(mockState.runProcessCalls[1]?.args.join(' ')).toContain('__ORCA_AGENT_PATH__')
  })
})
