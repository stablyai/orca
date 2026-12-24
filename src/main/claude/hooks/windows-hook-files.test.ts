import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'

type ProcessSpec = Parameters<typeof runProcess>[0]
type ProcessResult = Awaited<ReturnType<typeof runProcess>>
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { ClaudeProfileSetup } from '../../claude-accounts/profiles/routing/claude-profile-launch-preparation'
import { describeClaudeProfile } from '../../claude-accounts/profiles/claude-profile-paths'
import { provisionClaudeAccountProfile } from '../../claude-accounts/profiles/setup/claude-profile-setup'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installManagedAgentHooks } from '../../agent-hooks/installation/managed-agent-hook-controls'
import { ClaudeHookService, claudeHookService } from '../hook-service'
import { getClaudeHookPluginDir } from './claude-hook-plugin'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getManagedScriptPath,
  getStatusLineInstallMarkerPath,
  getWindowsManagedLifecycleHook
} from './hook-settings'
import {
  checkWindowsClaudeHookExecutable,
  getWindowsClaudeHookExecutablePath,
  resetWindowsClaudeHookCheckForTesting
} from './windows-hook-files'

const mocked = vi.hoisted(() => ({
  runProcess: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>(),
  sentEvents: [] as { event: string; properties: Record<string, unknown> }[]
}))

vi.mock(import('@orca/process-host'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, runProcess: mocked.runProcess }
})

vi.mock('../../agent-hooks/installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: vi.fn(async () => ({
    claude: { state: 'found', executablePath: 'C:\\tools\\claude.exe' }
  }))
}))

vi.mock(import('../cli-capabilities/claude-hook-event-versions'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    probeClaudeCliVersion: vi.fn(async () => '2.1.139'),
    probeRecentClaudeCliVersion: vi.fn(async () => '2.1.139')
  }
})

vi.mock('../../codex-cli/command', () => ({
  resolveClaudeCommandAsync: vi.fn(async () => 'C:\\tools\\claude.exe')
}))

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({
    fetch: async (_url: string, options: RequestInit) => {
      const body = Buffer.from(await new Response(options.body).arrayBuffer())
      const json = body[0] === 0x1f ? gunzipSync(body) : body
      const { batch }: { batch: { event: string; properties: Record<string, unknown> }[] } =
        JSON.parse(json.toString())
      mocked.sentEvents.push(...batch)
      return new Response('{}', { status: 200 })
    }
  })
}))

const OK_OUTCOME: ProcessResult = {
  code: 0,
  signal: null,
  stdout: '{}\r\n',
  stderr: '',
  timedOut: false
}
const TIMEOUT_OUTCOME: ProcessResult = {
  code: null,
  signal: null,
  stdout: '',
  stderr: '',
  timedOut: true
}

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const hostResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function setResourcesPath(value: string | undefined): void {
  Object.defineProperty(process, 'resourcesPath', {
    value,
    configurable: true,
    writable: true
  })
}

function makeAppEnv(userData: string): AppEnvironment {
  return {
    getPath: (name) => (name === 'userData' ? userData : join(userData, name)),
    getAppPath: () => userData,
    getVersion: () => '1.5.0',
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
}

function makeProfileSetup(dataRoot: string, userHome: string): ClaudeProfileSetup {
  const router = {
    userHome,
    userConfigDir: () => undefined,
    checkAddress: () => Promise.resolve('ready'),
    selectedProfile: () => null
  } as unknown as ClaudeProfileRouter
  return new ClaudeProfileSetup(
    {
      dataRoot,
      getSettings: () => ({
        ...getDefaultSettings(userHome),
        agentStatusHooksEnabled: true
      }),
      runSetup: (job) =>
        provisionClaudeAccountProfile({
          dataRoot: job.dataRoot,
          profile: job.profile,
          userHome: job.userHome,
          userConfigDir: job.userConfigDir,
          skipManagedHooks: job.skipManagedHooks,
          resumeHooksOnly: job.resumeHooksOnly,
          installHooks: job.hooks
            ? ({ configDir }) =>
                new ClaudeHookService().install({
                  configDir,
                  claudeVersion: job.claudeVersion,
                  windowsNativeHook: job.windowsNativeHook
                })
            : null
        })
    },
    router,
    Promise.resolve(),
    { invalidateAccountHomes: () => {} }
  )
}

async function waitForPluginHooks(userData: string, expected: string): Promise<string> {
  const hooksPath = join(getClaudeHookPluginDir(userData), 'hooks', 'hooks.json')
  let raw = ''
  await vi.waitFor(() => {
    expect(existsSync(hooksPath)).toBe(true)
    raw = readFileSync(hooksPath, 'utf8')
    expect(raw).toContain(expected)
  })
  return raw
}

describe('Windows Claude hook helper startup check', () => {
  let root: string
  let home: string
  let userData: string
  let dataRoot: string
  let resourcesDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-win-helper-check-'))
    home = join(root, 'home')
    userData = join(root, 'userData')
    dataRoot = join(root, 'profiles')
    resourcesDir = join(root, 'resources')
    mkdirSync(join(home, '.claude'), { recursive: true })
    mkdirSync(join(resourcesDir, 'bin'), { recursive: true })
    mkdirSync(userData, { recursive: true })
    mkdirSync(dataRoot, { recursive: true })
    writeFileSync(join(resourcesDir, 'bin', 'orca-agent-hook.exe'), 'MZ-fake-helper')

    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    setPlatform('win32')
    setResourcesPath(resourcesDir)
    setAppEnvironment(makeAppEnv(userData))
    resetWindowsClaudeHookCheckForTesting()
    mocked.runProcess.mockReset()
    mocked.sentEvents.length = 0
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    if (hostPlatform) {
      Object.defineProperty(process, 'platform', hostPlatform)
    }
    if (hostResourcesPath) {
      Object.defineProperty(process, 'resourcesPath', hostResourcesPath)
    } else {
      Reflect.deleteProperty(process, 'resourcesPath')
    }
    resetWindowsClaudeHookCheckForTesting()
    rmSync(root, { recursive: true, force: true })
  })

  it('shares one probe across concurrent default and profile installs and matches #81078 byte for byte when healthy', async () => {
    const probe = Promise.withResolvers<ProcessResult>()
    mocked.runProcess.mockReturnValue(probe.promise)

    const profile = describeClaudeProfile(dataRoot, 'acct-1', {
      executionHostId: 'local',
      runtime: 'host'
    })
    const setup = makeProfileSetup(dataRoot, home)

    const defaultRun = installManagedAgentHooks(null, { agents: ['claude'] })
    const profileRun = setup.setUp(profile)

    await vi.waitFor(() => expect(mocked.runProcess).toHaveBeenCalledTimes(1))
    const exePath = getWindowsClaudeHookExecutablePath(getManagedScriptPath(CLAUDE_HOOK_SETTINGS))
    expect(mocked.runProcess).toHaveBeenCalledWith({
      program: exePath,
      args: [],
      env: { SystemRoot: 'C:\\Windows' },
      input: '',
      timeoutMs: 3_000,
      maxOutputBytes: 4_096,
      terminationBarrier: true
    })

    probe.resolve(OK_OUTCOME)
    const [statuses, report] = await Promise.all([defaultRun, profileRun])
    expect(statuses[0]?.state).toBe('installed')
    expect(report.outcome).toBe('prepared')
    expect(report.surfaces.hooks).toBe('merged')
    expect(mocked.runProcess).toHaveBeenCalledTimes(1)

    const defaultSettingsPath = getConfigPath(CLAUDE_HOOK_SETTINGS)
    const probedBytes = readFileSync(defaultSettingsPath, 'utf8')
    expect(probedBytes).toContain(JSON.stringify(exePath))
    expect(readFileSync(join(profile.home, 'settings.json'), 'utf8')).toContain(
      JSON.stringify(exePath)
    )

    // Compare against the un-probed #81078 direct install on a clean copy of the same home.
    rmSync(defaultSettingsPath, { force: true })
    rmSync(getStatusLineInstallMarkerPath(CLAUDE_HOOK_SETTINGS), { force: true })
    claudeHookService.install({ claudeVersion: '2.1.139' })
    expect(probedBytes).toBe(readFileSync(defaultSettingsPath, 'utf8'))
  })

  it('falls back to .cmd + matching pane plugin on blocked helper, stays byte-stable, preserves unknown, and recovers on next healthy start', async () => {
    const defaultSettingsPath = getConfigPath(CLAUDE_HOOK_SETTINGS)
    const scriptPath = getManagedScriptPath(CLAUDE_HOOK_SETTINGS)
    const exePath = getWindowsClaudeHookExecutablePath(scriptPath)
    const fallbackCommand = getWindowsManagedLifecycleHook(scriptPath).command

    // 1. Blocked start -> .cmd fallback + matching pane plugin + byte-stable repeat.
    mocked.runProcess.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    const [blocked] = await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(blocked?.state).toBe('installed')
    expect(mocked.runProcess).toHaveBeenCalledTimes(1)
    const cmdBytes = readFileSync(defaultSettingsPath, 'utf8')
    expect(cmdBytes).not.toContain('orca-agent-hook.exe')
    expect(cmdBytes).toContain(JSON.stringify(fallbackCommand))
    const pluginCmd = await waitForPluginHooks(userData, JSON.stringify(fallbackCommand))
    expect(pluginCmd).not.toContain('orca-agent-hook.exe')

    const cmdMtime = statSync(defaultSettingsPath).mtimeMs
    await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(mocked.runProcess).toHaveBeenCalledTimes(1)
    expect(readFileSync(defaultSettingsPath, 'utf8')).toBe(cmdBytes)
    expect(statSync(defaultSettingsPath).mtimeMs).toBe(cmdMtime)

    // 2. Unknown (timeout) preserves existing .cmd on disk.
    resetWindowsClaudeHookCheckForTesting()
    mocked.runProcess.mockResolvedValue(TIMEOUT_OUTCOME)
    await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(readFileSync(defaultSettingsPath, 'utf8')).toBe(cmdBytes)
    expect(statSync(defaultSettingsPath).mtimeMs).toBe(cmdMtime)

    // 3. Recovery to .exe on next healthy start.
    resetWindowsClaudeHookCheckForTesting()
    mocked.runProcess.mockResolvedValue(OK_OUTCOME)
    const [recovered] = await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(recovered?.state).toBe('installed')
    const exeBytes = readFileSync(defaultSettingsPath, 'utf8')
    expect(exeBytes).toContain(JSON.stringify(exePath))
    await waitForPluginHooks(userData, 'orca-agent-hook.exe')

    // 4. Unknown (timeout) preserves existing .exe on disk.
    resetWindowsClaudeHookCheckForTesting()
    mocked.runProcess.mockResolvedValue(TIMEOUT_OUTCOME)
    const exeMtime = statSync(defaultSettingsPath).mtimeMs
    await installManagedAgentHooks(null, { agents: ['claude'] })
    expect(readFileSync(defaultSettingsPath, 'utf8')).toBe(exeBytes)
    expect(statSync(defaultSettingsPath).mtimeMs).toBe(exeMtime)

    // 5. Fresh profile (no prior hooks on disk) under a hung probe caps at 250ms, falls back to .cmd, and succeeds.
    rmSync(defaultSettingsPath, { force: true })
    resetWindowsClaudeHookCheckForTesting()
    const hung = Promise.withResolvers<ProcessResult>()
    mocked.runProcess.mockReturnValue(hung.promise)
    const freshProfile = describeClaudeProfile(dataRoot, 'acct-fresh', {
      executionHostId: 'local',
      runtime: 'host'
    })
    const startedAt = Date.now()
    const report = await makeProfileSetup(dataRoot, home).setUp(freshProfile)
    expect(Date.now() - startedAt).toBeLessThan(1_500)
    expect(report.outcome).toBe('prepared')
    expect(report.surfaces.hooks).toBe('merged')
    const freshBytes = readFileSync(join(freshProfile.home, 'settings.json'), 'utf8')
    expect(freshBytes).toContain(JSON.stringify(fallbackCommand))
    expect(freshBytes).not.toContain('orca-agent-hook.exe')
    hung.resolve(TIMEOUT_OUTCOME)
    await checkWindowsClaudeHookExecutable(scriptPath)
  })

  it('sends windows_claude_hook_helper_checked once on healthy installs, on failures/changes, and never when opted out', async () => {
    for (const envVar of [
      'DO_NOT_TRACK',
      'ORCA_TELEMETRY_DISABLED',
      'CI',
      'GITHUB_ACTIONS',
      'GITLAB_CI',
      'CIRCLECI',
      'TRAVIS',
      'BUILDKITE',
      'JENKINS_URL',
      'TEAMCITY_VERSION'
    ]) {
      vi.stubEnv(envVar, '')
    }
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_write_key')
    vi.resetModules()

    const { initTelemetry, shutdownTelemetry, track } = await import('../../telemetry/client')
    const freshHookFiles = await import('./windows-hook-files')
    freshHookFiles.setWindowsClaudeHookHelperTelemetry((result) => {
      track('windows_claude_hook_helper_checked', { result })
    })
    let settings: GlobalSettings = {
      ...getDefaultSettings(home),
      telemetry: {
        optedIn: true,
        installId: '11111111-1111-4111-8111-111111111111',
        existedBeforeTelemetryRelease: false
      }
    }
    let settingsWrites = 0
    const store = {
      getActivityBarPosition: () => 'side',
      getSettings: () => settings,
      updateSettings: (patch: Partial<GlobalSettings>) => {
        settingsWrites++
        settings = { ...settings, ...patch }
        return settings
      }
    } as unknown as Store

    const runStart = async (outcome: () => Promise<ProcessResult>): Promise<void> => {
      freshHookFiles.resetWindowsClaudeHookCheckForTesting()
      mocked.runProcess.mockImplementation(outcome)
      initTelemetry(store, (start) => start())
      await freshHookFiles.checkWindowsClaudeHookExecutable(
        getManagedScriptPath(CLAUDE_HOOK_SETTINGS)
      )
      await shutdownTelemetry()
    }

    // Start 1: healthy -> sent once and saved.
    await runStart(async () => OK_OUTCOME)
    expect(settings.telemetry?.windowsClaudeHookHelperResult).toBe('ok')
    // Start 2: healthy again -> suppressed.
    await runStart(async () => OK_OUTCOME)
    // Start 3: blocked -> sent and saved.
    await runStart(() => Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })))
    expect(settings.telemetry?.windowsClaudeHookHelperResult).toBe('denied')
    const writesAfterFirstDenied = settingsWrites
    // Start 4: still blocked -> sent again, no extra settings write.
    await runStart(() => Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })))
    expect(settingsWrites).toBe(writesAfterFirstDenied)
    // Start 5: recovered -> sent once and saved.
    await runStart(async () => OK_OUTCOME)
    expect(settings.telemetry?.windowsClaudeHookHelperResult).toBe('ok')
    // Start 6: opted out -> sends nothing and does not overwrite saved helper result.
    settings = { ...settings, telemetry: { ...settings.telemetry!, optedIn: false } }
    await runStart(() => Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })))
    expect(settings.telemetry?.windowsClaudeHookHelperResult).toBe('ok')

    const results = mocked.sentEvents
      .filter((entry) => entry.event === 'windows_claude_hook_helper_checked')
      .map((entry) => entry.properties.result)
    expect(results).toEqual(['ok', 'denied', 'denied', 'ok'])
  })

  it('does not probe on non-Windows hosts', async () => {
    setPlatform('linux')
    const state = await checkWindowsClaudeHookExecutable(getManagedScriptPath(CLAUDE_HOOK_SETTINGS))
    expect(state).toBe('unknown')
    expect(mocked.runProcess).not.toHaveBeenCalled()
  })
})
