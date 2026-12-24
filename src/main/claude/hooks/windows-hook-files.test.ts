import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { eventSchemas } from '../../../shared/telemetry/telemetry-event-registry'
import { installManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-controls'
import { describeClaudeProfile } from '../../claude-accounts/profiles/claude-profile-paths'
import { ClaudeProfileSetup } from '../../claude-accounts/profiles/routing/claude-profile-launch-preparation'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { provisionClaudeAccountProfile } from '../../claude-accounts/profiles/setup/claude-profile-setup'
import { ClaudeHookService, claudeHookService } from '../hook-service'
import { getClaudeHookPluginDir } from './claude-hook-plugin'
import * as hookSettings from './hook-settings'
import * as winHooks from './windows-hook-files'

type ProcessResult = Awaited<ReturnType<typeof runProcess>>
const mocked = vi.hoisted(() => ({ runProcess: vi.fn<typeof runProcess>() }))
vi.mock(import('@orca/process-host'), async (orig) => ({
  ...(await orig()),
  runProcess: mocked.runProcess
}))
vi.mock('../../agent-hooks/installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: vi.fn(async () => ({
    claude: { state: 'found', executablePath: 'C:\\tools\\claude.exe' }
  }))
}))
vi.mock(import('../cli-capabilities/claude-hook-event-versions'), async (orig) => ({
  ...(await orig()),
  probeClaudeCliVersion: vi.fn(async () => '2.1.139'),
  probeRecentClaudeCliVersion: vi.fn(async () => '2.1.139')
}))
vi.mock('../../codex-cli/command', () => ({
  resolveClaudeCommandAsync: vi.fn(async () => 'C:\\tools\\claude.exe')
}))

const OK: ProcessResult = { code: 0, signal: null, stdout: '{}\r\n', stderr: '', timedOut: false }
const TIMED_OUT = { code: null, signal: null, stdout: '', stderr: '', timedOut: true }
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const hostResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

async function readPluginHooks(userData: string, expected: string): Promise<string> {
  const path = join(getClaudeHookPluginDir(userData), 'hooks', 'hooks.json')
  let raw = ''
  await vi.waitFor(() => {
    raw = existsSync(path) ? readFileSync(path, 'utf8') : ''
    expect(raw).toContain(expected)
  })
  return raw
}

describe('Windows Claude hook helper check', () => {
  let root: string, home: string, userData: string, dataRoot: string, reasons: string[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-win-helper-check-'))
    ;[home, userData, dataRoot] = ['home', 'userData', 'profiles'].map((s) => join(root, s))
    const resourcesDir = join(root, 'resources')
    for (const dir of [join(home, '.claude'), join(resourcesDir, 'bin'), userData, dataRoot]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(resourcesDir, 'bin', 'orca-agent-hook.exe'), 'MZ-fake-helper')
    for (const [k, v] of [
      ['HOME', home],
      ['USERPROFILE', home],
      ['CLAUDE_CONFIG_DIR', ''],
      ['SystemRoot', 'C:\\Windows']
    ] as const) {
      vi.stubEnv(k, v)
    }
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true })
    setAppEnvironment({
      getPath: (n) => (n === 'userData' ? userData : join(userData, n)),
      getAppPath: () => userData,
      getVersion: () => '1.5.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    winHooks.resetWindowsClaudeHookCheckForTesting()
    reasons = []
    winHooks.setWindowsClaudeHookHelperTelemetry((reason) => {
      expect(eventSchemas.windows_claude_hook_helper_checked.safeParse({ reason }).success).toBe(
        true
      )
      reasons.push(reason)
    })
    mocked.runProcess.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (hostPlatform) {
      Object.defineProperty(process, 'platform', hostPlatform)
    }
    if (hostResources) {
      Object.defineProperty(process, 'resourcesPath', hostResources)
    } else {
      Reflect.deleteProperty(process, 'resourcesPath')
    }
    winHooks.setWindowsClaudeHookHelperTelemetry(() => {})
    winHooks.resetWindowsClaudeHookCheckForTesting()
    rmSync(root, { recursive: true, force: true })
  })

  it('matches base branch byte for byte when healthy and emits no telemetry', async () => {
    mocked.runProcess.mockResolvedValue(OK)
    const [status] = await installManagedAgentHooks(null, { agents: ['claude'] })
    const exePath = winHooks.getWindowsClaudeHookExecutablePath(
      hookSettings.getManagedScriptPath(hookSettings.CLAUDE_HOOK_SETTINGS)
    )
    expect(status?.state).toBe('installed')
    expect(mocked.runProcess).toHaveBeenCalledTimes(1)
    expect(mocked.runProcess).toHaveBeenCalledWith({
      program: exePath,
      args: [],
      env: { SystemRoot: 'C:\\Windows' },
      input: '',
      timeoutMs: 3_000,
      maxOutputBytes: 4_096,
      terminationBarrier: true
    })
    expect(reasons).toEqual([])
    const settingsPath = hookSettings.getConfigPath(hookSettings.CLAUDE_HOOK_SETTINGS)
    const probedBytes = readFileSync(settingsPath, 'utf8')
    expect(probedBytes).toContain(JSON.stringify(exePath))
    rmSync(settingsPath, { force: true })
    rmSync(hookSettings.getStatusLineInstallMarkerPath(hookSettings.CLAUDE_HOOK_SETTINGS), {
      force: true
    })
    claudeHookService.install({ claudeVersion: '2.1.139' })
    expect(probedBytes).toBe(readFileSync(settingsPath, 'utf8'))
  })

  it('falls back to .cmd for settings, pane plugin, and accounts, emits once, and recovers next start', async () => {
    const settingsPath = hookSettings.getConfigPath(hookSettings.CLAUDE_HOOK_SETTINGS)
    const fallback = JSON.stringify(
      hookSettings.getWindowsManagedLifecycleHook(
        hookSettings.getManagedScriptPath(hookSettings.CLAUDE_HOOK_SETTINGS)
      ).command
    )
    mocked.runProcess.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await installManagedAgentHooks(null, { agents: ['claude'] })
    await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(mocked.runProcess).toHaveBeenCalledTimes(1)
    expect(reasons).toEqual(['denied'])
    expect(readFileSync(settingsPath, 'utf8')).toContain(fallback)
    expect(readFileSync(settingsPath, 'utf8')).not.toContain('orca-agent-hook.exe')
    expect(await readPluginHooks(userData, fallback)).not.toContain('orca-agent-hook.exe')

    let jobBlocked: boolean | undefined
    const router = {
      userHome: home,
      userConfigDir: () => undefined,
      checkAddress: () => Promise.resolve('ready'),
      selectedProfile: () => null
    } as unknown as ClaudeProfileRouter
    const setup = new ClaudeProfileSetup(
      {
        dataRoot,
        getSettings: () => ({ ...getDefaultSettings(home), agentStatusHooksEnabled: true }),
        runSetup: async (job) => {
          jobBlocked = job.windowsHookHelperBlocked
          winHooks.setWindowsClaudeHookHelperBlocked(false)
          winHooks.setWindowsClaudeHookHelperBlocked(job.windowsHookHelperBlocked === true)
          return provisionClaudeAccountProfile({
            ...job,
            installHooks: ({ configDir }) =>
              new ClaudeHookService().install({ configDir, claudeVersion: job.claudeVersion })
          })
        }
      },
      router,
      Promise.resolve(),
      { invalidateAccountHomes: () => {} }
    )
    const profile = describeClaudeProfile(dataRoot, 'acct-1', {
      executionHostId: 'local',
      runtime: 'host'
    })
    expect((await setup.setUp(profile)).outcome).toBe('prepared')
    expect(jobBlocked).toBe(true)
    const accountBytes = readFileSync(join(profile.home, 'settings.json'), 'utf8')
    expect(accountBytes).toContain(fallback)
    expect(accountBytes).not.toContain('orca-agent-hook.exe')

    winHooks.resetWindowsClaudeHookCheckForTesting()
    reasons = []
    mocked.runProcess.mockResolvedValue(OK)
    await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(readFileSync(settingsPath, 'utf8')).toContain('orca-agent-hook.exe')
    await readPluginHooks(userData, 'orca-agent-hook.exe')
    expect(reasons).toEqual([])
  })

  it('caps a slow helper at 250ms, keeps direct hooks, and records timeout without blocking', async () => {
    const scriptPath = hookSettings.getManagedScriptPath(hookSettings.CLAUDE_HOOK_SETTINGS)
    const exePath = winHooks.getWindowsClaudeHookExecutablePath(scriptPath)
    const pending = Promise.withResolvers<ProcessResult>()
    mocked.runProcess.mockReturnValue(pending.promise)
    const startedAt = Date.now()
    const [status] = await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(status?.state).toBe('installed')
    expect(
      readFileSync(hookSettings.getConfigPath(hookSettings.CLAUDE_HOOK_SETTINGS), 'utf8')
    ).toContain(JSON.stringify(exePath))
    pending.resolve(TIMED_OUT)
    await winHooks.checkWindowsClaudeHookExecutable(scriptPath)
    expect(winHooks.isWindowsClaudeHookHelperBlocked()).toBe(false)
    expect(reasons).toEqual(['timeout'])
  })
})
