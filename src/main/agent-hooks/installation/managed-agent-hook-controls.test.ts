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
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'
import { prepareCodexPinnedLaunchHome } from '../../codex/history/resume/codex-pinned-launch-home-preparation'
import { claudeHookService } from '../../claude/hook-service'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { reconcileRetainedCodexHookHomes } from '../../codex/hooks/installation/retained-codex-hook-state'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { grantCodexProjectTrust } from '../../codex/trust/project-trust/codex-project-trust-transaction'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import {
  reconcileStartupManagedAgentHooks,
  startDesktopAgentHooks
} from './managed-agent-hook-startup'
import {
  _internals as reconciliation,
  reconcileCodexHooksForLaunch
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from './managed-agent-hook-controls'
import {
  clearManagedAgentHookOutcomes,
  recordManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'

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
    const result = await runCodexHookPassRequest(request)
    return {
      effects: result.effects,
      observation: result.observation,
      ...(result.effectsError ? { effectsError: new Error(result.effectsError.message) } : {}),
      ...(result.config
        ? {
            config:
              'error' in result.config
                ? { error: new Error(result.config.error.message) }
                : result.config
          }
        : {})
    }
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
    overrides = {
      claude: createFakeBin(binDir, 'claude'),
      cursor: createFakeBin(binDir, 'cursor'),
      kimi: createFakeBin(binDir, 'kimi'),
      openclaude: createFakeBin(binDir, 'openclaude')
    }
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

  it('restricts script refresh and discovery to the selection while preserving disk evidence', async () => {
    const cursorDir = join(testHome, '.cursor')
    mkdirSync(cursorDir, { recursive: true })
    const cursorConfigPath = join(cursorDir, 'hooks.json')
    const sentinel = JSON.stringify({
      version: 1,
      hooks: { stop: [{ command: '/stale/.orca/agent-hooks/cursor-hook.sh' }] }
    })
    writeFileSync(cursorConfigPath, sentinel, 'utf8')

    const waiting = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentCmdOverrides: overrides }
    expect(await installManagedAgentHooks(waiting, { agents: TEST_AGENTS })).toEqual([])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.orca'))).toBe(false)

    const live: AgentHookInstallStatus[] = TEST_AGENTS.map((agent) => ({
      agent,
      state: 'not_installed',
      configPath: '',
      managedHooksPresent: false,
      detail: null
    }))
    const resolved = { ...admitted, agentCmdOverrides: overrides }
    recordManagedAgentHookOutcomes([{ ...live[0], state: 'skipped', skipReason: 'cli_not_found' }])
    const installedCursor: AgentHookInstallStatus = {
      ...live[0],
      state: 'installed',
      managedHooksPresent: true
    }
    expect(mergeManagedAgentHookReport([installedCursor], resolved)).toEqual([installedCursor])
    expect(
      mergeManagedAgentHookReport(live, resolved).map((row) => [
        row.agent,
        row.state,
        row.skipReason
      ])
    ).toEqual([
      ['cursor', 'skipped', 'hooks_disabled'],
      ['kimi', 'not_installed', undefined],
      ['openclaude', 'not_installed', undefined]
    ])
    const scriptDir = join(testHome, '.orca', 'agent-hooks')
    mkdirSync(scriptDir, { recursive: true })
    const cursorScript = join(scriptDir, managedScriptFileName('cursor'))
    writeFileSync(cursorScript, 'untouched')
    const installed = await installManagedAgentHooks(resolved, { agents: TEST_AGENTS })
    expect(readFileSync(cursorScript, 'utf8')).toBe('untouched')
    expect(installed.map((r) => [r.agent, r.state])).toEqual([
      ['openclaude', 'installed'],
      ['kimi', 'installed']
    ])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(true)

    // Master-off script refresh: skips on v3, runs on old profiles (platform-correct filename).
    const scriptPath = join(scriptDir, managedScriptFileName('kimi'))
    expect(existsSync(scriptPath)).toBe(true)
    const stale =
      process.platform === 'win32' ? '@echo off\r\nREM stale\r\n' : '#!/bin/sh\n# stale\n'
    writeFileSync(scriptPath, stale, 'utf8')
    await refreshManagedAgentHookScripts(
      { agents: ['kimi'] },
      { ...resolved, agentStatusHooksEnabled: false }
    )
    expect(readFileSync(scriptPath, 'utf8')).toBe(stale)
    await refreshManagedAgentHookScripts({ agents: ['kimi'] }, { agentStatusHooksEnabled: false })
    expect(readFileSync(scriptPath, 'utf8')).not.toBe(stale)
  })

  it('drains started work before removal and releases the queue on failure', async () => {
    const gate = suspension()
    vi.spyOn(claudeHookService, 'refreshManagedScripts').mockImplementationOnce(gate.pause)
    const settings: AgentHookConsentGlobalSettings = {
      agentHookAdmission: { version: 3, phase: 'settled' }
    }
    const install = installManagedAgentHooks(
      { ...settings, agentCmdOverrides: overrides },
      { agents: ['claude', 'kimi'] }
    )
    await gate.entered
    const remove = applyAgentStatusHooksEnabled(false, settings, { agents: ['kimi'] })
    gate.release()
    await Promise.all([install, remove])
    expect(
      existsSync(join(testHome, '.kimi-code', 'config.toml')) &&
        readFileSync(join(testHome, '.kimi-code', 'config.toml'), 'utf8').includes(
          'orca-managed-kimi-hooks'
        )
    ).toBe(false)
    await expect(
      installManagedAgentHooks(settings, {
        agents: ['kimi'],
        shouldContinue: () => {
          throw new Error('cancelled')
        }
      })
    ).rejects.toThrow('cancelled')
    expect(
      (
        await installManagedAgentHooks(
          { ...settings, agentCmdOverrides: overrides },
          { agents: ['kimi'] }
        )
      )[0].state
    ).toBe('installed')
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

  function codexHomes() {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'managed')
    mkdirSync(systemHomePath)
    mkdirSync(runtimeHomePath)
    const retired = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/bin/sh "/old/agent-hooks/codex-hook.sh"' }] }
        ]
      }
    })
    const systemHooks = join(systemHomePath, 'hooks.json')
    const runtimeHooks = join(runtimeHomePath, 'hooks.json')
    writeFileSync(systemHooks, retired)
    return { systemHomePath, runtimeHomePath, retired, systemHooks, runtimeHooks }
  }

  const allSelected: AgentHookConsentGlobalSettings = {
    agentHookAdmission: { version: 3, phase: 'settled' }
  }
  it.each([true, false])(
    'retained homes use live permission only on admitted profiles (%s)',
    async (hasAdmission) => {
      const { runtimeHomePath, runtimeHooks } = codexHomes()
      const other = join(testHome, 'other')
      mkdirSync(other)
      let settings = { ...(hasAdmission ? allSelected : {}), agentStatusHooksEnabled: true }
      const gate = suspension()
      installGate = gate
      const work = reconcileRetainedCodexHookHomes({
        hookService: codexHookService,
        settings,
        getSettings: () => settings,
        runtimeHomePaths: [runtimeHomePath, other]
      })
      await gate.entered
      settings = { ...settings, agentStatusHooksEnabled: false }
      gate.release()
      await work
      if (hasAdmission) {
        expect(existsSync(join(other, 'hooks.json'))).toBe(false)
      } else {
        expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
        expect(readFileSync(join(other, 'hooks.json'), 'utf8')).toContain('codex-hook')
      }
    }
  )

  function startAccount(home: string, getSettings: () => AgentHookConsentGlobalSettings) {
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
      resolveCodexAccountHomes: () => [home],
      resolveCodexLaunchHome: () => home
    })
  }

  it('removes managed hooks from a separate account on explicit off, preserving user hooks', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    writeFileSync(
      systemHooks,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'keep-me' }] }] } })
    )
    let settings = { ...allSelected, agentStatusHooksEnabled: true }
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    settings = { ...settings, agentStatusHooksEnabled: false }
    const [status] = await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(status.managedHooksPresent).toBe(false)
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain(managedScriptFileName('codex'))
    expect(readFileSync(runtimeHooks, 'utf8')).toContain('keep-me')
  })

  it('strips a relocated managed command from a previously prepared account on Off', async () => {
    const { runtimeHomePath, runtimeHooks, retired } = codexHomes()
    writeFileSync(runtimeHooks, retired)
    const settings = { ...allSelected, agentStatusHooksEnabled: false }
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    await applyAgentStatusHooksEnabled(false, settings, { agents: ['codex'] })
    expect(readFileSync(runtimeHooks, 'utf8')).not.toContain('/old/')
  })

  it('does not rewrite the selected account when managed startup finishes after Codex', async () => {
    const { runtimeHomePath, runtimeHooks } = codexHomes()
    const settings = {
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['codex'] },
      agentCmdOverrides: { codex: createFakeBin(join(testHome, 'bin'), 'codex') }
    } satisfies NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    const edited = '{"hooks":{}}'
    writeFileSync(runtimeHooks, edited)
    await reconcileStartupManagedAgentHooks({
      getSettings: () => settings,
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    expect(readFileSync(runtimeHooks, 'utf8')).toBe(edited)
    await codexHookService.reconcileHooks()
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
  })

  it('completes account repair alongside a pinned real-home launch', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks } = codexHomes()
    let settings = admitted
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    settings = allSelected
    const [status] = await Promise.all([
      codexHookService.reconcileHooks(),
      reconcileCodexHooksForLaunch()
    ])
    expect(status.managedHooksPresent).toBe(true)
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
    expect(readFileSync(systemHooks, 'utf8')).not.toContain('/old/')
  })

  it('releases a pinned real-home launch while account repair is suspended', async () => {
    const { runtimeHomePath } = codexHomes()
    let settings = admitted
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    settings = allSelected
    const gate = suspension()
    installGate = gate
    const repair = codexHookService.reconcileHooks()
    const launch = reconcileCodexHooksForLaunch()
    try {
      await gate.entered
      expect(await Promise.race([launch.then(() => true), setImmediate(false)])).toBe(true)
    } finally {
      gate.release()
      await Promise.all([repair, launch])
    }
  })

  it('keeps a real-home launch held and prepares the selected account on enable', async () => {
    const { runtimeHomePath, runtimeHooks, systemHooks, retired } = codexHomes()
    let settings = admitted
    startAccount(runtimeHomePath, () => settings)
    await reconcileCodexHooksForLaunch()
    await reconciliation.settledForTesting()
    expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
    expect(existsSync(runtimeHooks)).toBe(false)
    settings = allSelected
    startAccount(runtimeHomePath, () => settings)
    await reconciliation.settledForTesting()
    expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
  })

  function launchHome(
    home: string,
    getSettings: () => ReturnType<typeof getDefaultSettings>,
    systemHomePath?: string
  ) {
    return createCodexRuntimeHomeLaunchPreparation({
      getSettings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync(_target, _env, options) {
          if (systemHomePath) {
            options?.deferConfigSync?.({ runtimeHomePath: home, systemHomePath })
          }
          return home
        }
      })
    })()
  }

  it('preserves unselected pinned homes and still prepares their history', async () => {
    const { runtimeHomePath, runtimeHooks, systemHomePath, systemHooks, retired } = codexHomes()
    writeFileSync(runtimeHooks, retired)
    const history = join(runtimeHomePath, 'history')
    await prepareCodexPinnedLaunchHome(
      {
        getSettings: () => ({ ...getDefaultSettings(testHome), ...admitted }),
        getRuntimeHome: () => ({
          async prepareAccountHistoryForPinnedHome(home) {
            writeFileSync(join(home, 'history'), 'ready')
          }
        }),
        ensureSocketGuard: () => {}
      },
      runtimeHomePath,
      systemHomePath
    )
    expect(readFileSync(history, 'utf8')).toBe('ready')
    expect(readFileSync(runtimeHooks, 'utf8')).toBe(retired)
    expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
  })

  it('mirrors and reuses unselected account config without a managed script', async () => {
    const { systemHomePath, runtimeHomePath, runtimeHooks } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...admitted }
    const launch = () => launchHome(runtimeHomePath, () => settings, systemHomePath)
    await launch()
    await launch()
    expect(await codexHookService.isConfigPreparationCurrent(runtimeHomePath)).toBe(true)
    writeFileSync(source, 'model = "two"\n')
    expect(await codexHookService.isConfigPreparationCurrent(runtimeHomePath)).toBe(false)
    await launch()
    expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "two"')
    expect(existsSync(runtimeHooks)).toBe(false)
  })

  it('serializes a config-only settings promotion and a project trust grant on the same TOML', async () => {
    const { systemHomePath, runtimeHomePath } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...admitted }
    const launch = () => launchHome(runtimeHomePath, () => settings, systemHomePath)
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
