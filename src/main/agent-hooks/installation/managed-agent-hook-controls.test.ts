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
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  ACP_STRUCTURED_CHAT_AGENT_IDS,
  LOCAL_STRUCTURED_CHAT_AGENT_IDS
} from '../../../shared/agent-session/capabilities/local-structured-agent-ids'
import { runCodexHookPassRequest } from '../../codex/hooks/installation/codex-hook-pass-worker'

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
import { CodexHookLaunchPreparation } from '../../codex/hooks/installation/codex-hook-launch-preparation'
import { _internals as codexHashLookupInternals } from '../../codex/trust/hooks/codex-hook-hash-lookup'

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
    codexHashLookupInternals.resetForTesting()
    testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-v3-'))
    mockedHome.current = testHome
    vi.stubEnv('KIMI_CODE_HOME', '')
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
    vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))
    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = {
      cursor: createFakeBin(binDir, 'cursor'),
      kimi: createFakeBin(binDir, 'kimi'),
      openclaude: createFakeBin(binDir, 'openclaude')
    }
  })

  afterEach(() => {
    codexHashLookupInternals.resetForTesting()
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

  it('re-reads live permission across async script refresh and install suspension (finding 2)', async () => {
    const scriptsDir = join(testHome, '.orca', 'agent-hooks')
    mkdirSync(scriptsDir, { recursive: true })
    const claudeScript = join(scriptsDir, managedScriptFileName('claude'))
    const cursorScript = join(scriptsDir, managedScriptFileName('cursor'))
    const stale =
      process.platform === 'win32' ? '@echo off\r\nREM stale\r\n' : '#!/bin/sh\n# stale\n'
    writeFileSync(claudeScript, stale, 'utf8')
    writeFileSync(cursorScript, stale, 'utf8')

    // Switch cursor to Chat after claude's script refresh begins; cursor's stale script must stay untouched.
    const base = {
      agentHookAdmission: { version: 3, phase: 'settled' } as const,
      agentDefaultSurface: 'terminal' as const,
      agentCmdOverrides: overrides
    }
    let refreshReads = 0
    await refreshManagedAgentHookScripts(base, {
      agents: ['claude', 'cursor'],
      getSettings: () =>
        ++refreshReads <= 1 ? base : { ...base, nativeChatProviders: { cursor: true } }
    })
    expect(readFileSync(claudeScript, 'utf8')).not.toBe(stale)
    expect(readFileSync(cursorScript, 'utf8')).toBe(stale)

    // Switch kimi to Chat after detection suspends; kimi config must not be written.
    let installReads = 0
    const results = await installManagedAgentHooks(base, {
      agents: ['kimi'],
      getSettings: () =>
        ++installReads <= 3 ? base : { ...base, nativeChatProviders: { kimi: true } }
    })
    expect(results).toEqual([])
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(false)
  })

  it('skips Codex refresh and strip on a mid-launch Chat switch while keeping disable strip (finding 1)', async () => {
    const systemHome = join(testHome, '.codex')
    const runtimeHome = join(testHome, 'managed-codex-home')
    mkdirSync(systemHome, { recursive: true })
    mkdirSync(runtimeHome, { recursive: true })
    writeFileSync(join(systemHome, 'hooks.json'), JSON.stringify({ hooks: {} }), 'utf8')
    const sentinel = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo sentinel' }] }] }
    })
    const runtimeHooksPath = join(runtimeHome, 'hooks.json')
    writeFileSync(runtimeHooksPath, sentinel, 'utf8')

    const prep = new CodexHookLaunchPreparation()
    // Mode switches to Chat before the pass runs while hooks stay enabled -> skip (no refresh overwrite).
    await prep.installForLaunchPrep(
      runtimeHome,
      false,
      () => true,
      undefined,
      () => false
    )
    expect(readFileSync(runtimeHooksPath, 'utf8')).toBe(sentinel)

    // Mode switches to Chat during the install worker while hooks stay enabled -> keep installed hooks (no strip).
    let writeChecks = 0
    await prep.installForLaunchPrep(
      runtimeHome,
      false,
      () => true,
      undefined,
      () => ++writeChecks === 1
    )
    expect(readFileSync(runtimeHooksPath, 'utf8')).toContain('codex-hook')

    // Master/agent disable during install worker still strips Orca hooks before launch.
    let enabledChecks = 0
    await prep.installForLaunchPrep(
      runtimeHome,
      false,
      () => ++enabledChecks === 1,
      undefined,
      () => true
    )
    expect(readFileSync(runtimeHooksPath, 'utf8')).not.toContain('codex-hook')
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
