import { build } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { describeClaudeProfile } from '../../claude-accounts/profiles/claude-profile-paths'
import { runClaudeProfileSetupInWorker } from '../../claude-accounts/profiles/setup/claude-profile-setup-worker'
import { getClaudeHookPluginDir } from './claude-hook-plugin'

type ProcessResult = Awaited<ReturnType<typeof runProcess>>
const CLAUDE_EXE = 'C:\\tools\\claude.exe'
const m = vi.hoisted(() => {
  const state: {
    runProcess: ReturnType<typeof vi.fn<typeof runProcess>>
    cliPresence: { state: 'found'; executablePath: string } | { state: 'not_found' }
    waitForPublish: (() => Promise<void>) | null
  } = {
    runProcess: vi.fn<typeof runProcess>(),
    cliPresence: { state: 'found', executablePath: 'C:\\tools\\claude.exe' },
    waitForPublish: null
  }
  return state
})
vi.mock(import('@orca/process-host'), async (o) => ({ ...(await o()), runProcess: m.runProcess }))
vi.mock(
  import('../../agent-hooks/installation/scripts/windows-native-hook-publish'),
  async (orig) => {
    const actual = await orig()
    return {
      ...actual,
      publishBundledWindowsNativeHookExecutable: async (destination, options) => {
        if (options.createMissing) {
          await m.waitForPublish?.()
        }
        return actual.publishBundledWindowsNativeHookExecutable(destination, options)
      }
    }
  }
)
vi.mock('../../agent-hooks/installation/local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: vi.fn(async () => ({ claude: m.cliPresence })),
  hydrateAgentCliShellPath: vi.fn(async () => {})
}))
vi.mock(import('../cli-capabilities/claude-hook-event-versions'), async (orig) => ({
  ...(await orig()),
  probeClaudeCliVersion: vi.fn(async () => '2.1.139'),
  probeRecentClaudeCliVersion: vi.fn(async () => '2.1.139')
}))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommandAsync: async () => CLAUDE_EXE }))

const OK: ProcessResult = { code: 0, signal: null, stdout: '{}\r\n', stderr: '', timedOut: false }
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const hostResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
const noop = () => {}
const no = () => false
const words = (s: string) => s.split(' ')
const MATCHER = new Set(
  words('PreToolUse PostToolUse PostToolUseFailure PermissionRequest Elicitation ElicitationResult')
)
const EVENTS_2_1_139 = words(
  'SessionStart UserPromptSubmit Stop StopFailure SubagentStart SubagentStop TeammateIdle ' +
    'PreToolUse PostToolUse PostToolUseFailure PermissionRequest PostCompact Elicitation ' +
    'ElicitationResult PostToolBatch'
)
const FALLBACK_SCRIPT =
  "$ProgressPreference='SilentlyContinue'; " +
  'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; ' +
  "$scriptPath = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; " +
  'if (Test-Path -LiteralPath $scriptPath -PathType Leaf) { & $scriptPath; exit $LASTEXITCODE }; ' +
  "[Console]::In.ReadToEnd() | Out-Null; Write-Output '{}'; exit 0"
const FALLBACK_HOOK = {
  type: 'command',
  command: `C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand ${Buffer.from(FALLBACK_SCRIPT, 'utf16le').toString('base64')}`,
  timeout: 10
}
const expectedBaseHooks = (h: Record<string, unknown>) =>
  Object.fromEntries(
    EVENTS_2_1_139.map((e) => [e, [MATCHER.has(e) ? { matcher: '*', hooks: [h] } : { hooks: [h] }]])
  )
const readHooks = (path: string) => JSON.parse(readFileSync(path, 'utf8')).hooks
const readHook = (path: string) => readHooks(path).PreToolUse[0].hooks[0]

function holdHelper() {
  let go!: () => void
  let resolve!: (r: ProcessResult) => void
  let reject!: (e: Error) => void
  const started = new Promise<void>((r) => (go = r))
  m.runProcess.mockImplementation(
    () => (go(), new Promise<ProcessResult>((res, rej) => ([resolve, reject] = [res, rej])))
  )
  return { started, resolve: (r: ProcessResult) => resolve(r), reject: (e: Error) => reject(e) }
}

function holdPublish() {
  let go!: () => void
  let release!: () => void
  const started = new Promise<void>((r) => (go = r))
  const gate = new Promise<void>((r) => (release = r))
  m.waitForPublish = () => (go(), gate)
  return { started, release }
}

describe('Windows Claude hook helper check', () => {
  let workerPath: string
  let root: string
  let settings: GlobalSettings
  let directHook: Record<string, unknown>
  const p = (...parts: string[]) => join(root, ...parts)
  const exePath = () => p('home', '.orca', 'agent-hooks', 'orca-agent-hook.exe')
  const settingsPath = () => p('home', '.claude', 'settings.json')
  const readPluginHook = (needle: string) =>
    vi.waitFor(() => {
      const file = join(getClaudeHookPluginDir(p('userData')), 'hooks', 'hooks.json')
      const raw = readFileSync(file, 'utf8')
      expect(raw).toContain(needle)
      return JSON.parse(raw).hooks.PreToolUse[0].hooks[0]
    })

  beforeAll(async () => {
    workerPath = join(mkdtempSync(join(tmpdir(), 'orca-win-helper-worker-')), 'worker.cjs')
    const entry = resolve(
      'src/main/claude-accounts/profiles/setup/claude-profile-setup-worker-entry.ts'
    )
    const js =
      "Object.defineProperty(process,'platform',{value:'win32',configurable:true});" +
      "Object.defineProperty(process,'resourcesPath',{value:process.env.ORCA_TEST_RESOURCES_PATH,configurable:true});" +
      "const h=require('node:worker_threads').workerData.userHome;" +
      "process.env.HOME=process.env.USERPROFILE=h;require('node:os').homedir=()=>h;"
    await build({
      entryPoints: [entry],
      outfile: workerPath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      mainFields: ['module', 'main'],
      external: ['electron'],
      banner: { js }
    })
  })
  afterAll(() => rmSync(dirname(workerPath), { recursive: true, force: true }))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-win-helper-check-'))
    words('home/.claude resources/bin userData profiles xdg').forEach((rel) =>
      mkdirSync(p(rel), { recursive: true })
    )
    writeFileSync(p('resources', 'bin', 'orca-agent-hook.exe'), 'MZ-helper-v1')
    words('HOME USERPROFILE').forEach((k) => vi.stubEnv(k, p('home')))
    vi.stubEnv('CODEX_HOME', p('home', '.codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.stubEnv('ORCA_TEST_RESOURCES_PATH', p('resources'))
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    words('CONFIG DATA STATE CACHE').forEach((k) => vi.stubEnv(`XDG_${k}_HOME`, p('xdg')))
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    Object.defineProperty(process, 'resourcesPath', { value: p('resources'), configurable: true })
    settings = {
      ...getDefaultSettings(p('home')),
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
    }
    const script = p('home', '.orca', 'agent-hooks', 'claude-hook.cmd')
    directHook = { type: 'command', command: exePath(), args: ['claude', script], timeout: 10 }
    m.cliPresence = { state: 'found', executablePath: CLAUDE_EXE }
    m.waitForPublish = null
    m.runProcess.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    if (hostPlatform) {
      Object.defineProperty(process, 'platform', hostPlatform)
    }
    void (hostResources
      ? Object.defineProperty(process, 'resourcesPath', hostResources)
      : Reflect.deleteProperty(process, 'resourcesPath'))
    rmSync(root, { recursive: true, force: true })
  })

  async function startFreshProcess() {
    vi.resetModules()
    const { setAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
    setAppEnvironment({
      getPath: (n) => (n === 'userData' ? p('userData') : p('userData', n)),
      getAppPath: () => p('userData'),
      getVersion: () => '1.5.0',
      isPackaged: () => true,
      onWillQuit: noop,
      exit: noop,
      getAppMetrics: () => []
    })
    const reasons: string[] = []
    const state = await import('./windows-hook-helper-state').catch(() => null)
    state?.setWindowsClaudeHookHelperTelemetry((reason) => reasons.push(reason))
    const [startup, controls, reconcile, launchPrep, routerMod] = await Promise.all([
      import('../../agent-hooks/installation/managed-agent-hook-startup'),
      import('../../agent-hooks/installation/managed-agent-hook-controls'),
      import('../../agent-hooks/installation/managed-agent-hook-launch-reconcile'),
      import('../../claude-accounts/profiles/routing/claude-profile-launch-preparation'),
      import('../../claude-accounts/profiles/routing/claude-profile-router')
    ])
    const getSettings = () => settings
    const startOpts = { getSettings, isQuitting: no, shouldHydrateShellPath: false }
    const settingsOpts = { agents: ['claude'] as const, userInitiated: true }
    const host = { executionHostId: 'local', runtime: 'host' } as const
    const runSetup = (job: Parameters<typeof runClaudeProfileSetupInWorker>[0]) =>
      runClaudeProfileSetupInWorker(job, workerPath)
    return {
      reasons,
      reconcileStartup: () => startup.reconcileStartupManagedAgentHooks(startOpts),
      applySettings: () => controls.applyAgentStatusHooksEnabled(true, settings, settingsOpts),
      reconcileLaunch: () =>
        reconcile.reconcileManagedAgentHooksForLaunch(getSettings, 'claude', no),
      setupAccountHook: async () => {
        const router = new routerMod.ClaudeProfileRouter({
          dataRoot: p('profiles'),
          userHome: p('home'),
          getSettings,
          runSetup
        })
        const setup = new launchPrep.ClaudeProfileSetup(
          { dataRoot: p('profiles'), getSettings, runSetup },
          router,
          Promise.resolve(),
          { invalidateAccountHomes: noop }
        )
        const profile = describeClaudeProfile(p('profiles'), 'acct-1', host)
        expect((await setup.setUp(profile)).outcome).toBe('prepared')
        return readHook(join(profile.home, 'settings.json'))
      }
    }
  }

  it('waits at startup for a blocked helper, falls back across default, plugin, and real account worker, and recovers on next start to base output', async () => {
    const held = holdHelper()
    const blockedStart = await startFreshProcess()
    const startup = blockedStart.reconcileStartup()
    await held.started
    expect(existsSync(settingsPath())).toBe(false)
    held.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await startup
    expect(readHooks(settingsPath())).toEqual(expectedBaseHooks(FALLBACK_HOOK))
    expect(await readPluginHook(FALLBACK_HOOK.command)).toEqual(FALLBACK_HOOK)
    expect(await blockedStart.setupAccountHook()).toEqual(FALLBACK_HOOK)
    await blockedStart.applySettings()
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)
    expect(blockedStart.reasons).toEqual(['denied'])

    m.runProcess.mockResolvedValue(OK)
    const healthyStart = await startFreshProcess()
    await healthyStart.reconcileStartup()
    expect(readHooks(settingsPath())).toEqual(expectedBaseHooks(directHook))
    expect(await readPluginHook(exePath())).toEqual(directHook)
    expect(await healthyStart.setupAccountHook()).toEqual(directHook)
    expect(healthyStart.reasons).toEqual([])
  })

  it('treats truncated stdout as bad_result and reuses the placed helper until missing', async () => {
    m.runProcess.mockResolvedValue({ ...OK, stdoutTruncated: true, outputTruncated: true })
    const truncatedStart = await startFreshProcess()
    await truncatedStart.reconcileStartup()
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)
    expect(await readPluginHook(FALLBACK_HOOK.command)).toEqual(FALLBACK_HOOK)
    expect(truncatedStart.reasons).toEqual(['bad_result'])

    m.runProcess.mockImplementation(async () => {
      writeFileSync(p('resources', 'bin', 'orca-agent-hook.exe'), 'MZ-helper-v2')
      return OK
    })
    const reuseStart = await startFreshProcess()
    await reuseStart.reconcileStartup()
    expect(readHook(settingsPath())).toEqual(directHook)
    expect(readFileSync(exePath(), 'utf8')).toBe('MZ-helper-v1')

    rmSync(exePath(), { force: true })
    await reuseStart.applySettings()
    expect(existsSync(exePath())).toBe(false)
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)
    expect(await readPluginHook(FALLBACK_HOOK.command)).toEqual(FALLBACK_HOOK)
  })

  it('skips helper on launch/unqueued Settings, caps startup and queued Settings at 3s across slow placement and cleanup, and counts timeout once', async () => {
    m.cliPresence = { state: 'not_found' }
    m.runProcess.mockReturnValue(new Promise<ProcessResult>(noop))
    const launchStart = await startFreshProcess()
    await launchStart.reconcileStartup()
    expect(existsSync(settingsPath())).toBe(false)

    m.cliPresence = { state: 'found', executablePath: CLAUDE_EXE }
    await launchStart.reconcileLaunch()
    await launchStart.applySettings()
    expect(readHook(settingsPath())).toEqual(directHook)
    expect(await readPluginHook(exePath())).toEqual(directHook)
    expect(m.runProcess).not.toHaveBeenCalled()

    rmSync(exePath(), { force: true })
    vi.useFakeTimers()
    const placement = holdPublish()
    const held = holdHelper()
    const timeoutStart = await startFreshProcess()
    const done: string[] = []
    const startup = timeoutStart.reconcileStartup().then(() => done.push('startup'))
    await placement.started
    const settingsChange = timeoutStart.applySettings().then(() => done.push('settings'))

    await vi.advanceTimersByTimeAsync(1_000)
    expect([done, timeoutStart.reasons, m.runProcess.mock.calls.length]).toEqual([[], [], 0])

    placement.release()
    await held.started

    await vi.advanceTimersByTimeAsync(1_999)
    expect([done, timeoutStart.reasons]).toEqual([[], []])

    await vi.advanceTimersByTimeAsync(1)
    await Promise.all([startup, settingsChange])
    expect(done).toEqual(['startup', 'settings'])
    expect(readHook(settingsPath())).toEqual(directHook)
    expect(timeoutStart.reasons).toEqual(['timeout'])

    await vi.advanceTimersByTimeAsync(1_200)
    held.resolve({ ...OK, code: null, stdout: '', timedOut: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(timeoutStart.reasons).toEqual(['timeout'])
    expect(m.runProcess).toHaveBeenCalledTimes(1)

    vi.useRealTimers()
    expect(await readPluginHook(exePath())).toEqual(directHook)
  })

  it('avoids competing writes during slow placement and reports only the first problem while applying late blocks', async () => {
    vi.useFakeTimers()

    const missingPlacement = holdPublish()
    const missingHeld = holdHelper()
    const missingStart = await startFreshProcess()
    const missingStartup = missingStart.reconcileStartup()
    await missingPlacement.started
    const missingSettings = missingStart.applySettings()

    await vi.advanceTimersByTimeAsync(3_000)
    await Promise.all([missingStartup, missingSettings])
    expect(existsSync(exePath())).toBe(false)
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)
    expect(missingStart.reasons).toEqual(['timeout'])

    missingPlacement.release()
    await missingHeld.started
    expect(existsSync(exePath())).toBe(true)

    missingHeld.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(missingStart.reasons).toEqual(['timeout'])
    await missingStart.applySettings()
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)

    writeFileSync(exePath(), 'MZ-helper-old')
    writeFileSync(p('resources', 'bin', 'orca-agent-hook.exe'), 'MZ-helper-old')
    const existingPlacement = holdPublish()
    const existingHeld = holdHelper()
    const existingStart = await startFreshProcess()
    const existingStartup = existingStart.reconcileStartup()
    await existingPlacement.started
    writeFileSync(p('resources', 'bin', 'orca-agent-hook.exe'), 'MZ-helper-v2')

    await vi.advanceTimersByTimeAsync(3_000)
    await existingStartup
    expect(readFileSync(exePath(), 'utf8')).toBe('MZ-helper-old')
    expect(readHook(settingsPath())).toEqual(directHook)
    expect(existingStart.reasons).toEqual(['timeout'])

    existingPlacement.release()
    await existingHeld.started
    expect(readFileSync(exePath(), 'utf8')).toBe('MZ-helper-v2')

    existingHeld.resolve({ ...OK, code: 1, stdout: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(existingStart.reasons).toEqual(['timeout'])
    expect(readHook(settingsPath())).toEqual(directHook)

    await existingStart.applySettings()
    expect(readHook(settingsPath())).toEqual(FALLBACK_HOOK)
    expect(existingStart.reasons).toEqual(['timeout'])

    vi.useRealTimers()
    expect(await readPluginHook(FALLBACK_HOOK.command)).toEqual(FALLBACK_HOOK)
  })
})
