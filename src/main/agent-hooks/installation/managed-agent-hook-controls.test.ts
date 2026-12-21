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

const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
  }
})

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from './managed-agent-hook-controls'
import {
  clearManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'
import { ClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { ACP_LAUNCH_SPECS } from '../../acp/launch/acp-launch-registry'
import { STRUCTURED_AGENT_RUNTIME_CATALOG } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  readAgentHookSettingsFromProfileState,
  updateAgentHookSettingsFromProfileState
} from '../../persistence/profile-state/offline-access/profile-state-offline-settings'
import { readProfileStateDomains } from '../../persistence/profile-state/documents/profile-state-domain-reader'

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

describe('v3 managed hook write predicate, removals, Agent View, and offline projections', () => {
  let prevKimiCodeHome: string | undefined
  let overrides: Record<string, string>
  let testHome = ''

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-v3-'))
    mockedHome.current = testHome
    prevKimiCodeHome = process.env.KIMI_CODE_HOME
    delete process.env.KIMI_CODE_HOME
    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = {
      cursor: createFakeBin(binDir, 'cursor'),
      kimi: createFakeBin(binDir, 'kimi'),
      openclaude: createFakeBin(binDir, 'openclaude')
    }
  })

  afterEach(() => {
    if (prevKimiCodeHome === undefined) {
      delete process.env.KIMI_CODE_HOME
    } else {
      process.env.KIMI_CODE_HOME = prevKimiCodeHome
    }
    const resolvedTmp = resolve(tmpdir())
    const resolvedHome = resolve(testHome)
    if (testHome && resolvedHome.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testHome, { recursive: true, force: true })
    }
    testHome = ''
    mockedHome.current = ''
  })

  it('keeps lightweight local Chat IDs aligned with the ACP and runtime registries', () => {
    expect(ACP_LAUNCH_SPECS.map((spec) => spec.agent)).toEqual([...ACP_STRUCTURED_CHAT_AGENT_IDS])
    expect(
      STRUCTURED_AGENT_RUNTIME_CATALOG.map((entry) => entry.metadata.definition.agent)
    ).toEqual([...LOCAL_STRUCTURED_CHAT_AGENT_IDS])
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

    // Master-off script refresh: skips on v3, runs on old profiles.
    const scriptPath = join(testHome, '.orca', 'agent-hooks', 'kimi-hook.sh')
    if (existsSync(scriptPath)) {
      writeFileSync(scriptPath, '#!/bin/sh\n# stale\n', 'utf8')
      await refreshManagedAgentHookScripts(
        { ...resolved, agentStatusHooksEnabled: false },
        { agents: ['kimi'] }
      )
      expect(readFileSync(scriptPath, 'utf8')).toBe('#!/bin/sh\n# stale\n')
      await refreshManagedAgentHookScripts({ agentStatusHooksEnabled: false }, { agents: ['kimi'] })
      expect(readFileSync(scriptPath, 'utf8')).not.toBe('#!/bin/sh\n# stale\n')
    }
  })

  it('keeps main removal behavior unchanged after switching CLI to Chat', async () => {
    const cliSettings = {
      agentHookAdmission: { version: 3, phase: 'settled' } as const,
      agentDefaultSurface: 'terminal' as const,
      agentCmdOverrides: overrides
    }
    await installManagedAgentHooks(cliSettings, { agents: ['cursor', 'kimi'] })
    const cursorConfigPath = join(testHome, '.cursor', 'hooks.json')
    const kimiConfigPath = join(testHome, '.kimi-code', 'config.toml')
    expect(readFileSync(cursorConfigPath, 'utf8')).toContain('cursor-hook')
    expect(readFileSync(kimiConfigPath, 'utf8')).toContain('kimi-hook')

    // Switch cursor and kimi to Chat, then disable cursor -> main still removes disabled cursor.
    const chatSettings = { ...cliSettings, agentDefaultSurface: 'chat' as const }
    await applyAgentStatusHooksEnabled(
      true,
      { ...chatSettings, disabledTuiAgents: ['cursor'] },
      { agents: ['cursor', 'kimi'] }
    )
    expect(readFileSync(cursorConfigPath, 'utf8')).not.toContain('cursor-hook')
    expect(readFileSync(kimiConfigPath, 'utf8')).toContain('kimi-hook')

    // Master off still removes kimi even while kimi is in Chat mode.
    await applyAgentStatusHooksEnabled(false, chatSettings, { agents: ['cursor', 'kimi'] })
    expect(readFileSync(kimiConfigPath, 'utf8')).not.toContain('kimi-hook')
  })

  it('gates only positive Agent View writes and preserves disable cleanup', async () => {
    const calls: boolean[] = []
    let releaseLoginEnv: (() => void) | undefined
    let firstCall = true
    const service = new ClaudeAgentViewService(testHome, {
      loginEnv: (options) => {
        if (!options?.cachedOnly && firstCall) {
          firstCall = false
          return new Promise((resolve) => {
            releaseLoginEnv = () => resolve({})
          })
        }
        return Promise.resolve({})
      },
      claudeOnPath: async () => true,
      listProfiles: async () => [],
      reconcileConfig: async (_path, enabled) => {
        calls.push(enabled)
      },
      ensurePlugin: async () => 'plugin'
    })

    const v3 = { agentHookAdmission: { version: 3, phase: 'settled' } as const }
    // Supersede an in-flight CLI enable with a Chat switch -> no write, no cached completion.
    service.reconcile({ ...v3, agentDefaultSurface: 'terminal' })
    await Promise.resolve()
    const chatReconcile = service.reconcile({ ...v3, agentDefaultSurface: 'chat' })
    releaseLoginEnv?.()
    await chatReconcile
    expect(calls).toEqual([])
    expect(service.read()).toBeUndefined()

    // Later switch to CLI runs because the skipped enable was not cached.
    await service.reconcile({ ...v3, agentDefaultSurface: 'terminal' })
    expect(calls).toEqual([true])
    expect(service.read()?.pluginDir).toBe('plugin')

    // Actual disable (navigation off) still cleans up even on a v3 Chat profile.
    await service.reconcile({
      ...v3,
      agentDefaultSurface: 'chat',
      claudeSubagentNavigationEnabled: false
    })
    expect(calls).toEqual([true, false])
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
      expect((domains.values.get('settings') as Record<string, unknown>).theme).toBe('dark')
    }
  })
})
