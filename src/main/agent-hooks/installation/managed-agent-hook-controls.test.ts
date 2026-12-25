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
    if (request.mode === 'mirror' && mirrorGate) {
      await mirrorGate.pause()
    }
    if (request.mode === 'install' && installGate) {
      await installGate.pause()
    }
    return runCodexHookPassRequest(request)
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
})
