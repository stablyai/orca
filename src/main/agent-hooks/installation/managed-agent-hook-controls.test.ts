import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import { claudeHookService } from '../../claude/hook-service'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { grantCodexProjectTrust } from '../../codex/trust/project-trust/codex-project-trust-transaction'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import {
  reconcileStartupManagedAgentHooks,
  startDesktopAgentHooks
} from './managed-agent-hook-startup'
import { _internals as reconciliation } from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import {
  isWindowsClaudeHookHelperBlocked,
  recordWindowsClaudeHookHelperProblem,
  resetWindowsHookHelperTelemetryForTesting,
  setWindowsClaudeHookHelperBlocked,
  setWindowsClaudeHookHelperTelemetry
} from '../../claude/hooks/windows-hook-helper-state'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { setWindowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import {
  getWindowsHookPostProgramPath,
  placeWindowsHookPostProgram,
  resetWindowsHookPostProgramForTesting
} from './scripts/windows-hook-post-program'

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from './managed-agent-hook-controls'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

function suspension() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  return {
    entered: entered.promise,
    release: release.resolve,
    pause: () => {
      entered.resolve()
      return release.promise
    }
  }
}

let mirrorGate: ReturnType<typeof suspension> | undefined
let installGate: ReturnType<typeof suspension> | undefined
let refreshReplyGate: ReturnType<typeof suspension> | undefined
let activeWorkerPasses = 0
let onWorkerPass: ((request: Parameters<typeof runCodexHookPassRequest>[0]) => void) | undefined
let runProcessOverride: (typeof ProcessHost)['runProcess'] | undefined
const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
  }
})
vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    runProcess: (options: Parameters<(typeof ProcessHost)['runProcess']>[0]) =>
      runProcessOverride ? runProcessOverride(options) : actual.runProcess(options)
  }
})
vi.mock('../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookPassOnTrustWorker: async (request: Parameters<typeof runCodexHookPassRequest>[0]) => {
    onWorkerPass?.(request)
    if (request.mode === 'mirror' && mirrorGate) {
      await mirrorGate.pause()
    }
    if (request.mode === 'install' && installGate) {
      await installGate.pause()
    }
    activeWorkerPasses += 1
    let result: Awaited<ReturnType<typeof runCodexHookPassRequest>>
    try {
      result = await runCodexHookPassRequest(request)
    } finally {
      activeWorkerPasses -= 1
    }
    if (request.mode === 'refresh' && refreshReplyGate) {
      const gate = refreshReplyGate
      refreshReplyGate = undefined
      await gate.pause()
    }
    return result
  }
}))

const TEST_AGENTS: readonly AgentHookTarget[] = ['cursor', 'kimi', 'openclaude']

function createFakeBin(dir: string, name: string): string {
  const fileName = process.platform === 'win32' ? `${name}.cmd` : name
  const binPath = join(dir, fileName)
  writeFileSync(binPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8')
  if (process.platform !== 'win32') {
    chmodSync(binPath, 0o755)
  }
  return binPath
}

function managedScriptFileName(agent: string): string {
  return process.platform === 'win32' ? `${agent}-hook.cmd` : `${agent}-hook.sh`
}

describe('managed hook selection', () => {
  let overrides: Record<string, string>
  let testHome = ''

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    hashes._internals.resetForTesting()
    testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-v3-'))
    mockedHome.current = testHome
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
    vi.stubEnv('KIMI_CODE_HOME', '')
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
    vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(testHome, 'orca-user-data'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))
    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = Object.fromEntries(
      ['claude', ...TEST_AGENTS].map((agent) => [agent, createFakeBin(binDir, agent)])
    )
  })
  afterEach(() => {
    hashes._internals.resetForTesting()
    reconciliation.resetForTesting()
    mirrorGate = undefined
    installGate = undefined
    refreshReplyGate = undefined
    activeWorkerPasses = 0
    onWorkerPass = undefined
    runProcessOverride = undefined
    resetWindowsHookPostProgramForTesting()
    setWindowsClaudeHookHelperBlocked(false)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    const resolvedTmp = resolve(tmpdir())
    const resolvedHome = resolve(testHome)
    if (testHome && resolvedHome.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testHome, { recursive: true, force: true })
    }
    testHome = ''
    mockedHome.current = ''
  })
  const admitted: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['kimi', 'openclaude'] }
  }

  it('drains started work before removal and releases the queue on failure', async () => {
    const gate = suspension()
    vi.spyOn(claudeHookService, 'refreshManagedScripts').mockImplementationOnce(gate.pause)
    const settings = { ...allSelected, agentCmdOverrides: overrides }
    const install = installManagedAgentHooks(settings, { agents: ['claude', 'kimi'] })
    await gate.entered
    const remove = applyAgentStatusHooksEnabled(false, settings, { agents: ['kimi'] })
    gate.release()
    await Promise.all([install, remove])
    const config = join(testHome, '.kimi-code', 'config.toml')
    const contents = existsSync(config) ? readFileSync(config, 'utf8') : ''
    expect(contents).not.toContain('orca-managed-kimi-hooks')
    await expect(
      installManagedAgentHooks(settings, {
        agents: ['kimi'],
        shouldContinue: () => {
          throw new Error('cancelled')
        }
      })
    ).rejects.toThrow('cancelled')
    const [status] = await installManagedAgentHooks(settings, { agents: ['kimi'] })
    expect(status.state).toBe('installed')
  })

  it('removes a disabled agent outside the positive selection and preserves user settings', async () => {
    const dir = join(testHome, '.kimi-code')
    mkdirSync(dir)
    const path = join(dir, 'config.toml')
    writeFileSync(path, 'model = "keep"\n')
    await installManagedAgentHooks(
      { ...admitted, agentCmdOverrides: overrides },
      { agents: ['kimi'] }
    )
    expect(readFileSync(path, 'utf8')).toContain('orca-managed-kimi-hooks')
    await applyAgentStatusHooksEnabled(
      true,
      {
        agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['codex'] },
        disabledTuiAgents: ['kimi']
      },
      { agents: ['kimi'], shouldContinue: () => false }
    )
    expect(readFileSync(path, 'utf8').trim()).toBe('model = "keep"')
  })

  function codexStopHook(command: string): string {
    return JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
  }

  function codexHomes() {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'managed')
    mkdirSync(systemHomePath)
    mkdirSync(runtimeHomePath)
    const retired = codexStopHook('/bin/sh "/old/agent-hooks/codex-hook.sh"')
    const systemHooks = join(systemHomePath, 'hooks.json')
    const runtimeHooks = join(runtimeHomePath, 'hooks.json')
    writeFileSync(systemHooks, retired)
    return { systemHomePath, runtimeHomePath, retired, systemHooks, runtimeHooks }
  }

  const allSelected: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 3, phase: 'settled' }
  }

  function startAccount(
    home: string | null,
    getSettings: () => AgentHookConsentGlobalSettings,
    selectedHome = () => home
  ) {
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue(hashes.CODEX_ANSWER_AWAITED)
    vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
      hashes.CODEX_ANSWER_AWAITED
    )
    vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
    startDesktopAgentHooks({
      store: {
        profileBornThisLoad: false,
        getSettings,
        updateSettingsAndFlush: async () => {}
      },
      providerMaintenanceReady: Promise.resolve(),
      isPackaged: false,
      installManagedHooks: false,
      isQuitting: () => false,
      resolveCodexAccountHomes: () => (home ? [home] : []),
      resolveCodexLaunchHome: selectedHome
    })
    return reconciliation.settledForTesting()
  }

  it('removes managed hooks from a separate account on explicit off, preserving user hooks', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    writeFileSync(systemHooks, codexStopHook('keep-me'))
    let settings = { ...allSelected, agentStatusHooksEnabled: true }
    await startAccount(runtimeHomePath, () => settings)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    settings = { ...settings, agentStatusHooksEnabled: false }
    const [status] = await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(status.managedHooksPresent).toBe(false)
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain(managedScriptFileName('codex'))
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('keep-me')
  })

  function configMirror(
    selection: AgentHookConsentGlobalSettings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
  ) {
    const { runtimeHomePath, systemHomePath, runtimeHooks } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...selection }
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          return runtimeHomePath
        }
      })
    })
    return { runtimeHomePath, runtimeHooks, source, launch }
  }

  it('serializes a config-only settings promotion and a project trust grant on the same TOML', async () => {
    const { runtimeHomePath, source, launch } = configMirror()
    await launch()
    writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "two"\n')
    const gate = suspension()
    mirrorGate = gate
    const mirror = launch()
    await gate.entered
    const grant = runExclusivelyForCodexTrustConfig(source, async () => {
      const beforeGrant = readFileSync(source, 'utf8')
      grantCodexProjectTrust([source], testHome, join(testHome, 'ledger.json'))
      return beforeGrant
    })
    gate.release()
    const [, beforeGrant] = await Promise.all([mirror, grant])
    expect(beforeGrant).toContain('model = "two"')
    const saved = readFileSync(source, 'utf8')
    expect(saved).toContain('model = "two"')
    expect(saved).toContain('trust_level = "trusted"')
  })

  function hooksOffSettings(phase: 'settled' | 'waiting' = 'settled') {
    return {
      ...getDefaultSettings(testHome),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3 as const, phase, autoOff: true as const }
    }
  }

  it('keeps settings current and last good hooks when hooks.json is unreadable for selected and pinned starts without main-thread copies', async () => {
    const systemHomePath = join(testHome, '.codex')
    const selectedHomePath = join(testHome, 'selected-home')
    const pinnedHomePath = join(testHome, 'pinned-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(selectedHomePath, { recursive: true })
    mkdirSync(pinnedHomePath, { recursive: true })

    const systemToml = join(systemHomePath, 'config.toml')
    const systemHooks = join(systemHomePath, 'hooks.json')
    writeFileSync(systemToml, 'model = "old"\n')
    writeFileSync(systemHooks, codexStopHook('echo keep-last-good'))

    let mainThreadSyncCalls = 0
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const settings = hooksOffSettings('settled')
    const launchSelected = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath: selectedHomePath, systemHomePath })
          return selectedHomePath
        }
      })
    })
    const pinnedDeps = {
      getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
      getSettings: () => settings,
      ensureSocketGuard: () => {}
    }

    await launchSelected()
    await prepareCodexPinnedLaunchHome(pinnedDeps, pinnedHomePath, systemHomePath)
    for (const home of [selectedHomePath, pinnedHomePath]) {
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('model = "old"')
      expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toContain('echo keep-last-good')
    }

    // Make system hooks.json unreadable across all platforms (EISDIR) while saving new settings.
    writeFileSync(systemToml, 'model = "new"\n')
    rmSync(systemHooks)
    mkdirSync(systemHooks)

    await launchSelected()
    await prepareCodexPinnedLaunchHome(pinnedDeps, pinnedHomePath, systemHomePath)
    for (const home of [selectedHomePath, pinnedHomePath]) {
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('model = "new"')
      expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toContain('echo keep-last-good')
    }
    expect(mainThreadSyncCalls).toBe(0)
  })

  it('delivers settings saved while an earlier start of the same home is waiting for the worker reply', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'late-save-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })

    const systemToml = join(systemHomePath, 'config.toml')
    writeFileSync(systemToml, 'model = "first"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), JSON.stringify({ hooks: {} }))

    let mainThreadSyncCalls = 0
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const settings = hooksOffSettings('settled')
    const launch = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          return runtimeHomePath
        }
      })
    })

    const gate = suspension()
    refreshReplyGate = gate
    const firstStart = launch()
    await gate.entered

    writeFileSync(systemToml, 'model = "late"\n')
    const secondStart = launch()
    gate.release()

    await Promise.all([firstStart, secondStart])
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "late"')
    expect(mainThreadSyncCalls).toBe(0)
  })

  it('shares one hook refresh across 4 concurrent resumes of the same home with known hashes and keeps waiting config-only', async () => {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'burst-home')
    const waitingHomePath = join(testHome, 'waiting-home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })
    mkdirSync(waitingHomePath, { recursive: true })

    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "burst"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo burst-hook'))
    vi.spyOn(hashes, 'readKnownCodexHookAnswer').mockReturnValue({
      kind: 'hashes',
      codexVersion: '0.177.3',
      hashes: {}
    })

    let refreshPasses = 0
    let mainThreadSyncCalls = 0
    onWorkerPass = (request) => {
      if (request.mode === 'refresh') {
        refreshPasses += 1
      }
    }
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        if (activeWorkerPasses === 0) {
          mainThreadSyncCalls += 1
        }
        return realSync(homes)
      }
    )

    const pinnedDeps = (phase: 'settled' | 'waiting') => ({
      getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
      getSettings: () => hooksOffSettings(phase),
      ensureSocketGuard: () => {}
    })

    await Promise.all(
      Array.from({ length: 4 }, () =>
        prepareCodexPinnedLaunchHome(pinnedDeps('settled'), runtimeHomePath, systemHomePath)
      )
    )
    expect(refreshPasses).toBe(1)
    expect(mainThreadSyncCalls).toBe(0)
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "burst"')
    expect(readFileSync(join(runtimeHomePath, 'hooks.json'), 'utf8')).toContain('echo burst-hook')

    await prepareCodexPinnedLaunchHome(pinnedDeps('waiting'), waitingHomePath, systemHomePath)
    expect(readFileSync(join(waitingHomePath, 'config.toml'), 'utf8')).toContain('model = "burst"')
    expect(existsSync(join(waitingHomePath, 'hooks.json'))).toBe(false)
  })

  function withBundledWindowsPostProgram(bytes: Buffer): {
    targetPath: string
    restore: () => void
  } {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const resourcesDir = join(testHome, 'resources')
    const bundledPath = join(resourcesDir, 'bin', 'orca-agent-hook.exe')
    mkdirSync(dirname(bundledPath), { recursive: true })
    writeFileSync(bundledPath, bytes)
    const prev = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesDir,
      configurable: true,
      writable: true
    })
    resetWindowsHookPostProgramForTesting()
    return {
      targetPath: getWindowsHookPostProgramPath(),
      restore: () => {
        resetWindowsHookPostProgramForTesting()
        if (prev) {
          Object.defineProperty(process, 'resourcesPath', prev)
        } else {
          Reflect.deleteProperty(process, 'resourcesPath')
        }
      }
    }
  }

  const processOut = (
    overrides: Partial<Awaited<ReturnType<(typeof ProcessHost)['runProcess']>>> = {}
  ): Awaited<ReturnType<(typeof ProcessHost)['runProcess']>> => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    timedOut: false,
    ...overrides
  })

  it('never places the Windows post helper with hooks off, without an agent, or from the refresh pass', async () => {
    const { targetPath, restore } = withBundledWindowsPostProgram(Buffer.from('candidate-v1'))
    mkdirSync(dirname(dirname(targetPath)), { recursive: true })
    let probes = 0
    const probed = Promise.withResolvers<void>()
    runProcessOverride = async () => {
      probes += 1
      probed.resolve()
      return processOut({ code: 17 })
    }
    try {
      const kimiCmd = join(testHome, 'win-bin', 'kimi.cmd')
      mkdirSync(dirname(kimiCmd), { recursive: true })
      writeFileSync(kimiCmd, '@echo off\r\n')

      // Refresh pass, hooks off, and no installed agent must neither copy nor probe.
      await refreshManagedAgentHookScripts(
        { resolveWindowsRuntimePath: false },
        { agentStatusHooksEnabled: false }
      )
      await refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false }, null)
      await reconcileStartupManagedAgentHooks({
        getSettings: () => ({
          ...getDefaultSettings(testHome),
          agentStatusHooksEnabled: false,
          agentCmdOverrides: { kimi: kimiCmd }
        }),
        isQuitting: () => false,
        shouldHydrateShellPath: false
      })
      await applyAgentStatusHooksEnabled(
        false,
        { ...allSelected, agentStatusHooksEnabled: false, agentCmdOverrides: { kimi: kimiCmd } },
        { agents: ['kimi'] }
      )
      await installManagedAgentHooks(
        {
          ...allSelected,
          agentStatusHooksEnabled: true,
          agentCmdOverrides: { kimi: join(testHome, 'missing', 'kimi.cmd') }
        },
        { agents: ['kimi'] }
      )
      expect(probes).toBe(0)
      expect(existsSync(targetPath)).toBe(false)

      const [status] = await installManagedAgentHooks(
        { ...allSelected, agentStatusHooksEnabled: true, agentCmdOverrides: { kimi: kimiCmd } },
        { agents: ['kimi'] }
      )
      expect(status.state).toBe('installed')
      await probed.promise
      await placeWindowsHookPostProgram()
      expect(probes).toBe(1)
      expect(readFileSync(targetPath).equals(Buffer.from('candidate-v1'))).toBe(true)
    } finally {
      restore()
    }
  })

  it('never places a candidate answering anything other than 17 into post\\ and removes rejected copies', async () => {
    const candidate = Buffer.from('bad-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const hooksDir = dirname(dirname(targetPath))
    const rejections: (typeof ProcessHost)['runProcess'][] = [
      async () => processOut({ code: 0, stdout: '{}' }),
      async () => processOut({ code: 1 }),
      async () => processOut({ code: null, signal: 'SIGTERM', timedOut: true }),
      async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      }
    ]
    try {
      for (const rejectRun of rejections) {
        resetWindowsHookPostProgramForTesting()
        runProcessOverride = rejectRun
        await placeWindowsHookPostProgram()
        const leftovers = existsSync(hooksDir)
          ? readdirSync(hooksDir).filter((name) => name.startsWith('.post-'))
          : []
        expect(existsSync(targetPath)).toBe(false)
        expect(leftovers).toEqual([])
        expect(isWindowsClaudeHookHelperBlocked()).toBe(false)
      }
      for (const [bytes, rejectRun] of [
        [Buffer.from('older-copy'), rejections[0]],
        [candidate, rejections[3]]
      ] as const) {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, bytes)
        resetWindowsHookPostProgramForTesting()
        runProcessOverride = rejectRun
        await placeWindowsHookPostProgram()
        expect(existsSync(targetPath)).toBe(false)
        expect(isWindowsClaudeHookHelperBlocked()).toBe(false)
      }
    } finally {
      restore()
    }
  })

  it('runs the probe through the Windows worker, rejects runs over 3 s even on exit 17, and separates telemetry', async () => {
    const { targetPath, restore } = withBundledWindowsPostProgram(Buffer.from('slow-candidate'))
    const events: { program: string; reason: string }[] = []
    let now = 1_000
    let directCalls = 0
    let workerCalls = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    runProcessOverride = async () => {
      directCalls += 1
      return processOut({ code: 17 })
    }
    const unused = () => {
      throw new Error('unused')
    }
    setWindowsDiscovery({
      abandoned: () => false,
      runVersion: async () => {
        workerCalls += 1
        now += 3_300
        return processOut({ code: 17, timedOut: false })
      },
      spawnShell: unused,
      query: unused
    })
    resetWindowsHookHelperTelemetryForTesting()
    setWindowsClaudeHookHelperTelemetry((reason, program) => events.push({ program, reason }))
    try {
      await placeWindowsHookPostProgram()
      expect({
        workerCalls,
        directCalls,
        exists: existsSync(targetPath),
        blocked: isWindowsClaudeHookHelperBlocked()
      }).toEqual({ workerCalls: 1, directCalls: 0, exists: false, blocked: false })

      recordWindowsClaudeHookHelperProblem('denied')
      expect(isWindowsClaudeHookHelperBlocked()).toBe(true)
      expect(events).toEqual([
        { program: 'post', reason: 'timeout' },
        { program: 'claude', reason: 'denied' }
      ])
    } finally {
      setWindowsDiscovery(undefined)
      setWindowsClaudeHookHelperTelemetry(() => {})
      resetWindowsHookHelperTelemetryForTesting()
      restore()
    }
  })

  it('never deletes post\\ when another instance replaces or publishes it during a failed check', async () => {
    const candidate = Buffer.from('candidate-a')
    const replacement = Buffer.from('instance-b-good')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    try {
      // Failed recheck of matching bytes must leave newer bytes published meanwhile.
      mkdirSync(dirname(targetPath), { recursive: true })
      writeFileSync(targetPath, candidate)
      runProcessOverride = async () => {
        writeFileSync(targetPath, replacement)
        return processOut({ code: 0 })
      }
      await placeWindowsHookPostProgram()
      expect(readFileSync(targetPath).equals(replacement)).toBe(true)

      // Failed staged check when target started absent must leave a new helper published meanwhile.
      rmSync(targetPath)
      resetWindowsHookPostProgramForTesting()
      runProcessOverride = async () => {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, replacement)
        return processOut({ code: 1 })
      }
      await placeWindowsHookPostProgram()
      expect(readFileSync(targetPath).equals(replacement)).toBe(true)
    } finally {
      restore()
    }
  })

  it('skips publishing if hooks turn off before rename, retries later in the same session, and sweeps old .post-UUID folders only', async () => {
    const candidate = Buffer.from('candidate-v2')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const hooksDir = dirname(dirname(targetPath))
    const staleDir = join(hooksDir, '.post-11111111-1111-4111-8111-111111111111')
    const unrelatedDir = join(hooksDir, '.post-unrelated')
    const freshDir = join(hooksDir, '.post-22222222-2222-4222-8222-222222222222')
    for (const dir of [staleDir, unrelatedDir, freshDir]) {
      mkdirSync(dir, { recursive: true })
    }
    const staleMtime = new Date(1_000_000_000_000)
    utimesSync(staleDir, staleMtime, staleMtime)
    utimesSync(unrelatedDir, staleMtime, staleMtime)

    let enabled = true
    let probes = 0
    runProcessOverride = async () => {
      if (++probes === 1) {
        enabled = false
      }
      return processOut({ code: 17 })
    }
    try {
      // Turning off after staging write completes skips starting the probe and allows retry.
      let checks = 0
      await placeWindowsHookPostProgram(() => ++checks < 4)
      expect(probes).toBe(0)
      expect(existsSync(staleDir)).toBe(false)
      expect(existsSync(unrelatedDir) && existsSync(freshDir)).toBe(true)
      expect(existsSync(targetPath)).toBe(false)

      await placeWindowsHookPostProgram(() => enabled)
      expect(existsSync(targetPath)).toBe(false)

      // Turning hooks back on in the same session starts placement again without a reset.
      enabled = true
      await placeWindowsHookPostProgram(() => enabled)
      expect(probes).toBe(2)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      restore()
    }
  })

  const FOUND_CODEX_HASHES = {
    kind: 'hashes' as const,
    codexVersion: 'codex-cli 0.129.0',
    hashes: { stop: 'sha256:stop', session_start: 'sha256:start' }
  }

  const startManagedAccount = (home: string) => {
    const settings = { ...allSelected, agentStatusHooksEnabled: true }
    startDesktopAgentHooks({
      store: {
        profileBornThisLoad: false,
        getSettings: () => settings,
        updateSettingsAndFlush: async () => {}
      },
      providerMaintenanceReady: Promise.resolve(),
      isPackaged: false,
      installManagedHooks: false,
      isQuitting: () => false,
      resolveCodexAccountHomes: () => [home],
      resolveCodexLaunchHome: () => home
    })
    return reconciliation.settledForTesting()
  }

  it('places nothing for a stopped WSL distro or missing Codex, and places for a found Codex with a managed account', async () => {
    const candidate = Buffer.from('codex-managed-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const { runtimeHomePath } = codexHomes()
    let probes = 0
    const probed = Promise.withResolvers<void>()
    runProcessOverride = async () => {
      probes += 1
      probed.resolve()
      return processOut({ code: 17 })
    }
    try {
      // Stopped WSL distro (null home) must never trigger host placement.
      await codexHookService.prepareRuntimeHomeForLaunch(
        null,
        { runtime: 'wsl', wslDistro: 'Ubuntu' },
        () => true,
        false
      )
      expect(probes).toBe(0)
      expect(existsSync(targetPath)).toBe(false)

      // Missing Codex with a managed account must never trigger placement.
      const answerSpy = vi
        .spyOn(hashes, 'resolveCodexHookAnswer')
        .mockResolvedValue({ kind: 'pending', failure: 'codex missing', codexMissing: true })
      vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
        hashes.CODEX_ANSWER_AWAITED
      )
      vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
      await startManagedAccount(runtimeHomePath)
      await Promise.resolve()
      expect(probes).toBe(0)
      expect(existsSync(targetPath)).toBe(false)

      // Found Codex with a managed account places the helper on startup repair.
      reconciliation.resetForTesting()
      answerSpy.mockResolvedValue(FOUND_CODEX_HASHES)
      await startManagedAccount(runtimeHomePath)
      await probed.promise
      await placeWindowsHookPostProgram()
      expect(probes).toBe(1)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      restore()
    }
  })

  it('does not wait for a slow Codex answer before returning managed-account repair', async () => {
    const candidate = Buffer.from('slow-answer-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const { runtimeHomePath } = codexHomes()
    const pathGate = Promise.withResolvers<string>()
    const answerGate =
      Promise.withResolvers<Awaited<ReturnType<typeof hashes.resolveCodexHookAnswer>>>()
    const probed = Promise.withResolvers<void>()
    runProcessOverride = async () => {
      probed.resolve()
      return processOut({ code: 17 })
    }
    vi.spyOn(hashes, 'resolveAppCodexPath').mockReturnValue(pathGate.promise)
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockReturnValue(answerGate.promise)
    vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
      hashes.CODEX_ANSWER_AWAITED
    )
    try {
      // Repair settles while both path lookup and Codex answer are still pending.
      await startManagedAccount(runtimeHomePath)
      expect(existsSync(targetPath)).toBe(false)
      pathGate.resolve(join(testHome, 'bin', 'codex'))
      answerGate.resolve(FOUND_CODEX_HASHES)
      await probed.promise
      await placeWindowsHookPostProgram()
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      pathGate.resolve(join(testHome, 'bin', 'codex'))
      answerGate.resolve(hashes.CODEX_ANSWER_AWAITED)
      restore()
    }
  })
})
