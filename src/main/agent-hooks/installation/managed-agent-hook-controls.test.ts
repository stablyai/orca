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
  type AgentHookWriteSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  ACP_STRUCTURED_CHAT_AGENT_IDS,
  LOCAL_STRUCTURED_CHAT_AGENT_IDS
} from '../../../shared/agent-session/capabilities/local-structured-agent-ids'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'

import * as presence from './local-agent-cli-presence'
import * as versions from '../../claude/cli-capabilities/claude-hook-event-versions'
import { claudeHookService } from '../../claude/hook-service'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { reconcileRetainedCodexHookHomes } from '../../codex/hooks/installation/retained-codex-hook-state'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import { grantCodexProjectTrust } from '../../codex/trust/project-trust/codex-project-trust-transaction'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { cleanupLegacyManagedHookRepresentations } from '../../codex/hooks/reconciliation/codex-hook-legacy-cleanup'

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

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from './managed-agent-hook-controls'
import {
  clearManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'
import { ACP_LAUNCH_SPECS } from '../../acp/launch/acp-launch-registry'
import { STRUCTURED_AGENT_RUNTIME_CATALOG } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  readAgentHookSettingsFromProfileState,
  updateAgentHookSettingsFromProfileState
} from '../../persistence/profile-state/offline-access/profile-state-offline-settings'
import { readProfileStateDomains } from '../../persistence/profile-state/documents/profile-state-domain-reader'

const TEST_AGENTS: readonly AgentHookTarget[] = ['cursor', 'kimi', 'openclaude']

const EXPECTED_ACP_CHAT_IDS = [
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'antigravity',
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'kiro',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'dsh',
  'qoder-cn'
] as const

const EXPECTED_LOCAL_STRUCTURED_CHAT_IDS = [
  'pi',
  'codex',
  'claude',
  ...EXPECTED_ACP_CHAT_IDS
] as const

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

describe('v3 managed hook write predicate, live rechecks, Codex mode veto, and offline projections', () => {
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

  it('keeps lightweight local Chat IDs aligned with the independent roster and registries', () => {
    expect([...ACP_STRUCTURED_CHAT_AGENT_IDS]).toEqual([...EXPECTED_ACP_CHAT_IDS])
    expect(ACP_LAUNCH_SPECS.map((spec) => spec.agent)).toEqual([...EXPECTED_ACP_CHAT_IDS])
    expect([...LOCAL_STRUCTURED_CHAT_AGENT_IDS]).toEqual([...EXPECTED_LOCAL_STRUCTURED_CHAT_IDS])
    expect(
      STRUCTURED_AGENT_RUNTIME_CATALOG.map((entry) => entry.metadata.definition.agent)
    ).toEqual([...EXPECTED_LOCAL_STRUCTURED_CHAT_IDS])
  })

  it('skips writes on v3 waiting, installs only CLI-eligible targets, keeps reports factual, and skips v3 master-off refresh', async () => {
    const cursorDir = join(testHome, '.cursor')
    mkdirSync(cursorDir, { recursive: true })
    const cursorConfigPath = join(cursorDir, 'hooks.json')
    const sentinel = JSON.stringify({
      version: 1,
      hooks: { stop: [{ command: '/stale/.orca/agent-hooks/cursor-hook.sh' }] }
    })
    writeFileSync(cursorConfigPath, sentinel, 'utf8')

    // v3 waiting touches nothing and returns no synthetic not_consented rows.
    const waiting = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentCmdOverrides: overrides }
    expect(await installManagedAgentHooks(waiting, { agents: TEST_AGENTS })).toEqual([])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.orca'))).toBe(false)

    // Factual status report reports not_installed without inventing not_consented.
    const live: AgentHookInstallStatus[] = TEST_AGENTS.map((agent) => ({
      agent,
      state: 'not_installed',
      configPath: '',
      managedHooksPresent: false,
      detail: null
    }))
    expect(
      mergeManagedAgentHookReport(live, { agentStatusHooksEnabled: true }).map((r) => [
        r.agent,
        r.state,
        r.skipReason
      ])
    ).toEqual([
      ['cursor', 'not_installed', undefined],
      ['kimi', 'not_installed', undefined],
      ['openclaude', 'not_installed', undefined]
    ])

    // Resolved Chat default with kimi overridden to CLI installs kimi and CLI-only openclaude, leaving cursor untouched.
    const resolved = {
      agentHookAdmission: { version: 3, phase: 'awaiting_launch' } as const,
      agentDefaultSurface: 'chat' as const,
      nativeChatProviders: { kimi: false },
      agentCmdOverrides: overrides
    }
    const installed = await installManagedAgentHooks(resolved, { agents: TEST_AGENTS })
    expect(installed.map((r) => [r.agent, r.state])).toEqual([
      ['openclaude', 'installed'],
      ['kimi', 'installed']
    ])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(true)

    // Master-off script refresh: skips on v3, runs on old profiles (platform-correct filename).
    const scriptPath = join(testHome, '.orca', 'agent-hooks', managedScriptFileName('kimi'))
    expect(existsSync(scriptPath)).toBe(true)
    const stale =
      process.platform === 'win32' ? '@echo off\r\nREM stale\r\n' : '#!/bin/sh\n# stale\n'
    writeFileSync(scriptPath, stale, 'utf8')
    await refreshManagedAgentHookScripts(
      { ...resolved, agentStatusHooksEnabled: false },
      { agents: ['kimi'] }
    )
    expect(readFileSync(scriptPath, 'utf8')).toBe(stale)
    await refreshManagedAgentHookScripts({ agentStatusHooksEnabled: false }, { agents: ['kimi'] })
    expect(readFileSync(scriptPath, 'utf8')).not.toBe(stale)
  })

  const admitted: NonNullable<AgentHookWriteSettings> = {
    agentHookAdmission: { version: 3, phase: 'settled' },
    agentDefaultSurface: 'terminal'
  }

  it('leaves the next script untouched when Chat is selected during a refresh', async () => {
    const dir = join(testHome, '.orca', 'agent-hooks')
    mkdirSync(dir, { recursive: true })
    const cursor = join(dir, managedScriptFileName('cursor'))
    writeFileSync(cursor, 'stale')
    const gate = suspension()
    vi.spyOn(claudeHookService, 'refreshManagedScripts').mockImplementationOnce(gate.pause)
    let settings = admitted
    const refresh = refreshManagedAgentHookScripts(settings, {
      agents: ['claude', 'cursor'],
      getSettings: () => settings
    })
    await gate.entered
    settings = { ...admitted, nativeChatProviders: { cursor: true } }
    gate.release()
    await refresh
    expect(readFileSync(cursor, 'utf8')).toBe('stale')
  })

  it('skips Kimi when Chat is selected during CLI detection', async () => {
    const gate = suspension()
    const detect = presence.detectLocalManagedAgentCliPresence
    vi.spyOn(presence, 'detectLocalManagedAgentCliPresence').mockImplementationOnce(
      async (...args) => {
        const found = await detect(...args)
        await gate.pause()
        return found
      }
    )
    let settings = { ...admitted, agentCmdOverrides: overrides }
    const install = installManagedAgentHooks(settings, {
      agents: ['kimi'],
      getSettings: () => settings
    })
    await gate.entered
    settings = { ...settings, nativeChatProviders: { kimi: true } }
    gate.release()
    expect(await install).toEqual([])
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(false)
  })

  it('uses the original CLI and disabled list for old-profile repair across script refresh', async () => {
    const gate = suspension()
    vi.spyOn(claudeHookService, 'refreshManagedScripts').mockImplementationOnce(gate.pause)
    const original = { agentCmdOverrides: overrides, agentStatusHooksEnabled: true }
    let changed = false
    const install = applyAgentStatusHooksEnabled(true, original, {
      agents: ['claude', 'kimi'],
      userInitiated: true,
      getSettings: () =>
        changed
          ? {
              agentStatusHooksEnabled: false,
              disabledTuiAgents: ['kimi'],
              agentCmdOverrides: { claude: join(testHome, 'missing') }
            }
          : original
    })
    await gate.entered
    changed = true
    gate.release()
    expect((await install).map((row) => row.state)).toEqual(['installed', 'installed'])
    expect(readFileSync(join(testHome, '.kimi-code', 'config.toml'), 'utf8')).toContain(
      'orca-managed-kimi-hooks'
    )
  })

  it.each([true, false])(
    'checks permission after the Claude version probe only for admitted profiles (%s)',
    async (hasAdmission) => {
      const gate = suspension()
      vi.spyOn(versions, 'probeClaudeCliVersion').mockImplementationOnce(async () => {
        await gate.pause()
        return '2.1.100'
      })
      const initial = { ...(hasAdmission ? admitted : {}), agentCmdOverrides: overrides }
      let enabled = true
      const install = installManagedAgentHooks(initial, {
        agents: ['claude'],
        shouldContinue: () => enabled,
        getSettings: () => ({ ...initial, agentStatusHooksEnabled: enabled })
      })
      await gate.entered
      enabled = false
      gate.release()
      await install
      expect(existsSync(join(testHome, '.claude', 'settings.json'))).toBe(!hasAdmission)
    }
  )

  it('removes explicitly disabled Kimi hooks in Chat and preserves user settings', async () => {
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
        ...admitted,
        agentDefaultSurface: 'chat',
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

  it.each([true, false])(
    'retained homes use live permission only on admitted profiles (%s)',
    async (hasAdmission) => {
      const { runtimeHomePath, runtimeHooks } = codexHomes()
      const other = join(testHome, 'other')
      mkdirSync(other)
      let settings = { ...(hasAdmission ? admitted : {}), agentStatusHooksEnabled: true }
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

  it('leaves the runtime file intact when Chat is selected during hash lookup', async () => {
    const { runtimeHomePath, runtimeHooks } = codexHomes()
    writeFileSync(runtimeHooks, '{"hooks":{}}')
    const gate = suspension()
    vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockImplementationOnce(async () => {
      await gate.pause()
      return null
    })
    const settings = { ...getDefaultSettings(testHome), ...admitted, agentStatusHooksEnabled: true }
    const work = launchHome(runtimeHomePath, () => settings)
    await gate.entered
    settings.agentDefaultSurface = 'chat'
    gate.release()
    await work
    expect(readFileSync(runtimeHooks, 'utf8')).toBe('{"hooks":{}}')
  })

  it.each(['chat', 'disable', 'old'])(
    'respects %s changes during the install worker',
    async (action) => {
      const { runtimeHomePath, runtimeHooks, systemHooks, retired } = codexHomes()
      const settings = {
        ...getDefaultSettings(testHome),
        ...(action === 'old' ? {} : admitted),
        agentStatusHooksEnabled: true
      }
      const gate = suspension()
      installGate = gate
      const work = launchHome(runtimeHomePath, () => settings)
      await gate.entered
      settings.agentDefaultSurface = 'chat'
      settings.agentStatusHooksEnabled = action === 'chat'
      gate.release()
      await work
      if (action === 'chat') {
        expect(readFileSync(runtimeHooks, 'utf8')).toContain(managedScriptFileName('codex'))
        expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
      } else {
        expect(readFileSync(runtimeHooks, 'utf8')).not.toContain(managedScriptFileName('codex'))
        if (action === 'old') {
          expect(readFileSync(systemHooks, 'utf8')).not.toContain('/old/agent-hooks')
        } else {
          expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
        }
      }
    }
  )

  it('rechecks conversion after waiting for the real-home trust lane', async () => {
    const { systemHomePath, systemHooks, retired } = codexHomes()
    const gate = suspension()
    const held = runExclusivelyForCodexTrustConfig(join(systemHomePath, 'config.toml'), gate.pause)
    await gate.entered
    let allowed = true
    const cleanup = cleanupLegacyManagedHookRepresentations(() => allowed)
    allowed = false
    gate.release()
    await held
    expect(await cleanup).toBe(false)
    expect(readFileSync(systemHooks, 'utf8')).toBe(retired)
  })

  it('mirrors and reuses Chat config without a managed script', async () => {
    const { systemHomePath, runtimeHomePath, runtimeHooks } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...admitted }
    settings.agentDefaultSurface = 'chat'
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

  it('serializes a Chat settings promotion and a project trust grant on the same TOML', async () => {
    const { systemHomePath, runtimeHomePath } = codexHomes()
    const source = join(systemHomePath, 'config.toml')
    writeFileSync(source, 'model = "one"\n')
    const settings = { ...getDefaultSettings(testHome), ...admitted }
    settings.agentDefaultSurface = 'chat'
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

  it('round-trips v3 admission, mode, overrides, enabled state, disabled agents, and cmd overrides across offline JSON and SQLite', () => {
    const profileDir = join(testHome, 'profile')
    mkdirSync(profileDir, { recursive: true })
    const location = {
      dataFile: join(profileDir, 'orca-data.json'),
      databaseFile: join(profileDir, 'profile-state.db'),
      profileId: 'default'
    }
    writeFileSync(
      location.dataFile,
      JSON.stringify({
        settings: {
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
          agentDefaultSurface: 'chat',
          nativeChatProviders: { codex: false, invalid: 'yes' },
          agentStatusHooksEnabled: true,
          disabledTuiAgents: ['cursor'],
          agentCmdOverrides: { claude: '/usr/local/bin/claude' },
          theme: 'dark'
        }
      }),
      'utf8'
    )

    const fromJson = readAgentHookSettingsFromProfileState(location)
    expect(fromJson).toEqual({
      agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
      agentDefaultSurface: 'chat',
      nativeChatProviders: { codex: false },
      agentStatusHooksEnabled: true,
      disabledTuiAgents: ['cursor'],
      agentCmdOverrides: { claude: '/usr/local/bin/claude' }
    })

    const offUpdate = updateAgentHookSettingsFromProfileState(location, false)
    expect(offUpdate.settings).toEqual({ ...fromJson, agentStatusHooksEnabled: false })
    const onUpdate = updateAgentHookSettingsFromProfileState(location, true)
    expect(onUpdate.settings).toEqual({ ...fromJson, agentStatusHooksEnabled: true })
    expect(readAgentHookSettingsFromProfileState(location)).toEqual(fromJson)

    // Unrelated fields survive SQLite migration and updates.
    const domains = readProfileStateDomains(location.databaseFile, location.profileId, ['settings'])
    expect(domains.kind).toBe('values')
    if (domains.kind === 'values') {
      const saved = domains.values.get('settings')
      expect(saved && typeof saved === 'object' ? Reflect.get(saved, 'theme') : undefined).toBe(
        'dark'
      )
    }
  })
})
