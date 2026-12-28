import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { startDesktopAgentHooks } from './managed-agent-hook-startup'
import { _internals as reconciliation } from '../../codex/hooks/reconciliation/codex-hook-reconcile'

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks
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
const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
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
})
