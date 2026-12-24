import { build } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { describeClaudeProfile } from '../../claude-accounts/profiles/claude-profile-paths'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { runClaudeProfileSetupInWorker } from '../../claude-accounts/profiles/setup/claude-profile-setup-worker'
import { getClaudeHookPluginDir } from './claude-hook-plugin'

type ProcessResult = Awaited<ReturnType<typeof runProcess>>
type CliPresence = { state: 'found'; executablePath: string } | { state: 'not_found' }

const mocked = vi.hoisted(() => ({
  runProcess: vi.fn<typeof runProcess>(),
  cliPresence: { state: 'found', executablePath: 'C:\\tools\\claude.exe' } as CliPresence
}))

vi.mock(import('@orca/process-host'), async (orig) => ({
  ...(await orig()),
  runProcess: mocked.runProcess
}))
vi.mock('../../agent-hooks/installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: vi.fn(async () => ({ claude: mocked.cliPresence })),
  hydrateAgentCliShellPath: vi.fn(async () => {})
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
const TIMED_OUT: ProcessResult = {
  code: null,
  signal: null,
  stdout: '',
  stderr: '',
  timedOut: true
}
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const hostResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

const MATCHER_EVENTS = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Elicitation',
  'ElicitationResult'
])
const WINDOWS_CMD_FALLBACK_COMMAND =
  'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgB0AGkAbgB1AGUAIAB9ACAAYwBhAHQAYwBoACAAewB9ADsAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAIAA9ACAASgBvAGkAbgAtAFAAYQB0AGgAIAAkAGUAbgB2ADoAVQBTAEUAUgBQAFIATwBGAEkATABFACAAJwAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABjAGwAYQB1AGQAZQAtAGgAbwBvAGsALgBjAG0AZAAnADsAIABpAGYAIAAoAFQAZQBzAHQALQBQAGEAdABoACAALQBMAGkAdABlAHIAYQBsAFAAYQB0AGgAIAAkAHMAYwByAGkAcAB0AFAAYQB0AGgAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJABzAGMAcgBpAHAAdABQAGEAdABoADsAIABlAHgAaQB0ACAAJABMAEEAUwBUAEUAWABJAFQAQwBPAEQARQAgAH0AOwAgAFsAQwBvAG4AcwBvAGwAZQBdADoAOgBJAG4ALgBSAGUAYQBkAFQAbwBFAG4AZAAoACkAIAB8ACAATwB1AHQALQBOAHUAbABsADsAIABXAHIAaQB0AGUALQBPAHUAdABwAHUAdAAgACcAewB9ACcAOwAgAGUAeABpAHQAIAAwAA=='
const CLAUDE_2_1_139_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PostCompact',
  'Elicitation',
  'ElicitationResult',
  'PostToolBatch'
] as const

function expectedBaseHooks(entry: Record<string, unknown>) {
  return Object.fromEntries(
    CLAUDE_2_1_139_EVENTS.map((eventName) => [
      eventName,
      [MATCHER_EVENTS.has(eventName) ? { matcher: '*', hooks: [entry] } : { hooks: [entry] }]
    ])
  )
}

async function readPluginJson(userData: string, expectedCommand: string): Promise<unknown> {
  const path = join(getClaudeHookPluginDir(userData), 'hooks', 'hooks.json')
  let parsed: unknown = null
  await vi.waitFor(() => {
    const raw = existsSync(path) ? readFileSync(path, 'utf8') : ''
    expect(raw).toContain(expectedCommand)
    parsed = JSON.parse(raw)
  })
  return parsed
}

describe('Windows Claude hook helper check', () => {
  let bundleRoot: string
  let workerPath: string
  let root: string
  let home: string
  let userData: string
  let dataRoot: string
  let resourcesDir: string
  let settings: GlobalSettings

  beforeAll(async () => {
    bundleRoot = mkdtempSync(join(tmpdir(), 'orca-win-helper-worker-'))
    workerPath = join(bundleRoot, 'claude-profile-setup-worker-entry.cjs')
    await build({
      entryPoints: [
        resolve('src/main/claude-accounts/profiles/setup/claude-profile-setup-worker-entry.ts')
      ],
      outfile: workerPath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      mainFields: ['module', 'main'],
      external: ['electron'],
      banner: {
        js: [
          "Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });",
          "Object.defineProperty(process, 'resourcesPath', { value: process.env.ORCA_TEST_RESOURCES_PATH, configurable: true });",
          "process.env.HOME = process.env.USERPROFILE = require('node:worker_threads').workerData.userHome;",
          "require('node:os').homedir = () => require('node:worker_threads').workerData.userHome;"
        ].join('\n')
      },
      logLevel: 'silent'
    })
  })

  afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-win-helper-check-'))
    ;[home, userData, dataRoot, resourcesDir] = ['home', 'userData', 'profiles', 'resources'].map(
      (s) => join(root, s)
    )
    for (const dir of [
      join(home, '.claude'),
      join(resourcesDir, 'bin'),
      userData,
      dataRoot,
      join(root, 'xdg')
    ]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(resourcesDir, 'bin', 'orca-agent-hook.exe'), 'MZ-helper-v1')
    for (const [k, v] of [
      ['HOME', home],
      ['USERPROFILE', home],
      ['CODEX_HOME', join(home, '.codex')],
      ['CLAUDE_CONFIG_DIR', ''],
      ['XDG_CONFIG_HOME', join(root, 'xdg')],
      ['XDG_DATA_HOME', join(root, 'xdg')],
      ['XDG_STATE_HOME', join(root, 'xdg')],
      ['XDG_CACHE_HOME', join(root, 'xdg')],
      ['ORCA_TEST_RESOURCES_PATH', resourcesDir],
      ['SystemRoot', 'C:\\Windows']
    ] as const) {
      vi.stubEnv(k, v)
    }
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true })
    settings = {
      ...getDefaultSettings(home),
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
    }
    mocked.cliPresence = { state: 'found', executablePath: 'C:\\tools\\claude.exe' }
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
    rmSync(root, { recursive: true, force: true })
  })

  async function startFreshProcess() {
    vi.resetModules()
    const { setAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
    setAppEnvironment({
      getPath: (n) => (n === 'userData' ? userData : join(userData, n)),
      getAppPath: () => userData,
      getVersion: () => '1.5.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const reasons: string[] = []
    try {
      const [{ eventSchemas }, state] = await Promise.all([
        import('../../../shared/telemetry/telemetry-event-registry'),
        import('./windows-hook-helper-state')
      ])
      state.setWindowsClaudeHookHelperTelemetry((reason) => {
        expect(eventSchemas.windows_claude_hook_helper_checked.safeParse({ reason }).success).toBe(
          true
        )
        reasons.push(reason)
      })
    } catch {
      // Base branch has no helper-state module; tests still run and fail on behavior.
    }
    const [startup, controls, reconcile, launchPrep] = await Promise.all([
      import('../../agent-hooks/installation/managed-agent-hook-startup'),
      import('../../agent-hooks/installation/managed-agent-hook-controls'),
      import('../../agent-hooks/installation/managed-agent-hook-launch-reconcile'),
      import('../../claude-accounts/profiles/routing/claude-profile-launch-preparation')
    ])
    const setupAccount = async () => {
      const router = {
        userHome: home,
        userConfigDir: () => undefined,
        checkAddress: () => Promise.resolve('ready'),
        selectedProfile: () => null
      } as unknown as ClaudeProfileRouter
      const setup = new launchPrep.ClaudeProfileSetup(
        {
          dataRoot,
          getSettings: () => settings,
          runSetup: (job) => runClaudeProfileSetupInWorker(job, workerPath)
        },
        router,
        Promise.resolve(),
        { invalidateAccountHomes: () => {} }
      )
      const profile = describeClaudeProfile(dataRoot, 'acct-1', {
        executionHostId: 'local',
        runtime: 'host'
      })
      const report = await setup.setUp(profile)
      return { profile, report }
    }
    return {
      reasons,
      reconcileStartup: () =>
        startup.reconcileStartupManagedAgentHooks({
          getSettings: () => settings,
          isQuitting: () => false,
          shouldHydrateShellPath: false
        }),
      installManaged: () => controls.installManagedAgentHooks(settings, { agents: ['claude'] }),
      reconcileLaunch: () =>
        reconcile.reconcileManagedAgentHooksForLaunch(
          () => settings,
          'claude',
          () => false
        ),
      setupAccount
    }
  }

  it('waits at startup for a blocked helper, falls back across default, plugin, and real account worker, and recovers on next start to base output', async () => {
    const scriptPath = join(home, '.orca', 'agent-hooks', 'claude-hook.cmd')
    const exePath = join(home, '.orca', 'agent-hooks', 'orca-agent-hook.exe')
    const settingsPath = join(home, '.claude', 'settings.json')
    const directHook = {
      type: 'command',
      command: exePath,
      args: ['claude', scriptPath],
      timeout: 10
    }
    const fallbackHook = { type: 'command', command: WINDOWS_CMD_FALLBACK_COMMAND, timeout: 10 }

    mocked.runProcess.mockImplementation(
      () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(Object.assign(new Error('denied'), { code: 'EACCES' })), 20)
        )
    )
    const blockedStart = await startFreshProcess()
    await blockedStart.reconcileStartup()

    const blockedSettings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(blockedSettings.hooks).toEqual(expectedBaseHooks(fallbackHook))
    expect(await readPluginJson(userData, fallbackHook.command)).toEqual({
      hooks: expectedBaseHooks(fallbackHook)
    })

    const blockedAccount = await blockedStart.setupAccount()
    expect(blockedAccount.report.outcome).toBe('prepared')
    expect(
      JSON.parse(readFileSync(join(blockedAccount.profile.home, 'settings.json'), 'utf8')).hooks
    ).toEqual(expectedBaseHooks(fallbackHook))

    await blockedStart.installManaged()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(fallbackHook)
    )
    expect(blockedStart.reasons).toEqual(['denied'])

    mocked.runProcess.mockResolvedValue(OK)
    const healthyStart = await startFreshProcess()
    await healthyStart.reconcileStartup()

    const healthySettings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(healthySettings.hooks).toEqual(expectedBaseHooks(directHook))
    expect(await readPluginJson(userData, exePath)).toEqual({
      hooks: expectedBaseHooks(directHook)
    })

    const healthyAccount = await healthyStart.setupAccount()
    expect(healthyAccount.report.outcome).toBe('prepared')
    expect(
      JSON.parse(readFileSync(join(healthyAccount.profile.home, 'settings.json'), 'utf8')).hooks
    ).toEqual(expectedBaseHooks(directHook))
    expect(healthyStart.reasons).toEqual([])
  })

  it('treats truncated stdout as bad_result and reuses the placed helper until missing', async () => {
    const scriptPath = join(home, '.orca', 'agent-hooks', 'claude-hook.cmd')
    const exePath = join(home, '.orca', 'agent-hooks', 'orca-agent-hook.exe')
    const settingsPath = join(home, '.claude', 'settings.json')
    const directHook = {
      type: 'command',
      command: exePath,
      args: ['claude', scriptPath],
      timeout: 10
    }
    const fallbackHook = { type: 'command', command: WINDOWS_CMD_FALLBACK_COMMAND, timeout: 10 }

    mocked.runProcess.mockResolvedValue({ ...OK, stdoutTruncated: true, outputTruncated: true })
    const truncatedStart = await startFreshProcess()
    await truncatedStart.reconcileStartup()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(fallbackHook)
    )
    expect(await readPluginJson(userData, fallbackHook.command)).toEqual({
      hooks: expectedBaseHooks(fallbackHook)
    })
    expect(truncatedStart.reasons).toEqual(['bad_result'])

    mocked.runProcess.mockImplementation(async () => {
      writeFileSync(join(resourcesDir, 'bin', 'orca-agent-hook.exe'), 'MZ-helper-v2')
      return OK
    })
    const reuseStart = await startFreshProcess()
    await reuseStart.reconcileStartup()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(directHook)
    )
    expect(readFileSync(exePath, 'utf8')).toBe('MZ-helper-v1')

    rmSync(exePath, { force: true })
    await reuseStart.installManaged()
    expect(existsSync(exePath)).toBe(false)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(fallbackHook)
    )
  })

  it('does not wait on launch reconciliation or Settings and keeps direct hooks on startup timeout', async () => {
    const scriptPath = join(home, '.orca', 'agent-hooks', 'claude-hook.cmd')
    const exePath = join(home, '.orca', 'agent-hooks', 'orca-agent-hook.exe')
    const settingsPath = join(home, '.claude', 'settings.json')
    const directHook = {
      type: 'command',
      command: exePath,
      args: ['claude', scriptPath],
      timeout: 10
    }

    mocked.cliPresence = { state: 'not_found' }
    mocked.runProcess.mockReturnValue(new Promise<ProcessResult>(() => {}))
    const launchStart = await startFreshProcess()
    await launchStart.reconcileStartup()
    expect(existsSync(settingsPath)).toBe(false)

    mocked.cliPresence = { state: 'found', executablePath: 'C:\\tools\\claude.exe' }
    await launchStart.reconcileLaunch()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(directHook)
    )

    await launchStart.installManaged()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(directHook)
    )
    expect(await readPluginJson(userData, exePath)).toEqual({
      hooks: expectedBaseHooks(directHook)
    })

    mocked.runProcess.mockResolvedValue(TIMED_OUT)
    const timeoutStart = await startFreshProcess()
    await timeoutStart.reconcileStartup()
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).hooks).toEqual(
      expectedBaseHooks(directHook)
    )
    expect(await readPluginJson(userData, exePath)).toEqual({
      hooks: expectedBaseHooks(directHook)
    })
    expect(timeoutStart.reasons).toEqual(['timeout'])
  })
})
