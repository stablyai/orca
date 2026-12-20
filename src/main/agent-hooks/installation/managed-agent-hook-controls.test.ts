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
  agentHookMasterOffPatchFromResults,
  agentHookMasterOnPatch,
  isAgentHookInstallEnabled,
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'

let testRoot = ''
let testHome = ''

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => testHome || actual.homedir()
  }
})

import * as claudeVersions from '../../claude/cli-capabilities/claude-hook-event-versions'
import { claudeHookService } from '../../claude/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { grokHookService } from '../../grok/hook-service'
import { ClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { reconcileClaudeAgentViewConfig } from '../../claude/agent-view/agent-view-config'
import { claudeAgentViewChord } from '../../claude/agent-view/agent-view-keybindings'
import { installClaudeAgentView } from '../../claude/agent-view/agent-view-install'
import { shouldRollbackSettingsOnIndeterminate } from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import { updateSettings } from '../../persistence/applying-settings/settings-update'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import {
  applyAgentStatusHooksEnabled,
  cleanupManagedAgentHooks,
  installManagedAgentHooks,
  resolveStartupManagedHookAction
} from './managed-agent-hook-controls'
import { MANAGED_AGENT_HOOK_INSTALLERS } from './managed-agent-hook-registry'
import {
  clearManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'
import { getSharedManagedScriptPath } from './scripts/managed-hook-script-path'

const TEST_AGENTS: readonly AgentHookTarget[] = ['cursor', 'kimi']
const ORIGINAL_PLATFORM = process.platform
const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'KIMI_CODE_HOME',
  'GROK_HOME',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'PATH'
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

describe('managed-agent-hook-controls binary consent, cleanup, peer protection, and Agent View', () => {
  const savedEnv = new Map<string, string | undefined>()
  let overrides: Record<string, string>

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    testRoot = mkdtempSync(join(tmpdir(), 'orca-hook-controls-consent-'))
    testHome = join(testRoot, 'home')
    mkdirSync(testHome, { recursive: true })
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
      delete process.env[key]
    }
    process.env.HOME = testHome
    process.env.XDG_CONFIG_HOME = join(testHome, '.config')
    process.env.CODEX_HOME = join(testHome, '.codex')
    process.env.CLAUDE_CONFIG_DIR = join(testHome, '.claude')
    process.env.PATH = join(testRoot, 'empty-bin')
    const binDir = join(testRoot, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = {
      cursor: createFakeBin(binDir, 'cursor'),
      kimi: createFakeBin(binDir, 'kimi')
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', { configurable: true, value: ORIGINAL_PLATFORM })
    for (const [key, value] of savedEnv.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    savedEnv.clear()
    const resolvedTmp = resolve(tmpdir())
    const resolvedRoot = resolve(testRoot)
    if (testRoot && resolvedRoot.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testRoot, { recursive: true, force: true })
    }
    testRoot = ''
    testHome = ''
  })

  it('writes nothing and reports not_consented on an active recorded-new profile without master all', async () => {
    const cursorDir = join(testHome, '.cursor')
    mkdirSync(cursorDir, { recursive: true })
    const cursorConfigPath = join(cursorDir, 'hooks.json')
    const sentinel = JSON.stringify({
      version: 1,
      hooks: {
        stop: [{ command: '/stale/.orca/agent-hooks/cursor-hook.sh' }]
      }
    })
    writeFileSync(cursorConfigPath, sentinel, 'utf8')

    const settings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { cursor: 'granted' as const },
      agentCmdOverrides: overrides
    }
    expect(resolveStartupManagedHookAction(settings, true)).toBe('skip')
    expect(resolveStartupManagedHookAction(settings, false)).toBe('install')

    const results = await installManagedAgentHooks(settings, {
      agents: TEST_AGENTS,
      consentActive: true
    })
    expect(results.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'skipped', 'not_consented'],
      ['kimi', 'skipped', 'not_consented']
    ])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.kimi-code'))).toBe(false)
    expect(existsSync(join(testHome, '.orca'))).toBe(false)

    // Unanswered global-off does not sweep a pristine home.
    const offUnanswered = await applyAgentStatusHooksEnabled(false, settings, {
      agents: TEST_AGENTS,
      consentActive: true
    })
    expect(offUnanswered).toEqual([])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)

    // Status report marks not_installed as not_consented but never masks present leftovers.
    const live: AgentHookInstallStatus[] = [
      {
        agent: 'cursor',
        state: 'installed',
        configPath: cursorConfigPath,
        managedHooksPresent: true,
        detail: null
      },
      {
        agent: 'kimi',
        state: 'not_installed',
        configPath: '',
        managedHooksPresent: false,
        detail: null
      }
    ]
    const report = mergeManagedAgentHookReport(live, settings, true)
    expect(report.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'installed', undefined],
      ['kimi', 'skipped', 'not_consented']
    ])
  })

  it('installs non-excluded agents under master all, uses supplied presence, and cleans settled off while keeping scripts', async () => {
    const masterOnSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'all' as const,
      agentHookConsent: { cursor: 'declined' as const },
      agentCmdOverrides: overrides
    }
    const partial = await installManagedAgentHooks(masterOnSettings, {
      agents: TEST_AGENTS,
      consentActive: true
    })
    expect(partial.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'skipped', 'not_consented'],
      ['kimi', 'installed', undefined]
    ])
    expect(existsSync(join(testHome, '.cursor'))).toBe(false)
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(true)

    // Pre-resolved presence map installs without re-probing and skips absent targets.
    const preResolved = await installManagedAgentHooks(
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all' as const
      },
      {
        agents: TEST_AGENTS,
        consentActive: true,
        presenceByAgent: {
          cursor: { state: 'found', executablePath: overrides.cursor },
          kimi: { state: 'missing' }
        }
      }
    )
    expect(preResolved.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'installed', undefined],
      ['kimi', 'skipped', 'cli_not_found']
    ])
    const cursorScriptPath = getSharedManagedScriptPath(
      process.platform === 'win32' ? 'cursor-hook.cmd' : 'cursor-hook.sh'
    )
    expect(existsSync(cursorScriptPath)).toBe(true)

    // Explicit off cleanup bypasses grant filtering, cleans disabled/absent targets, and retains shared scripts.
    const settledOff = await applyAgentStatusHooksEnabled(
      false,
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'never' as const,
        disabledTuiAgents: ['cursor']
      },
      { agents: TEST_AGENTS, consentActive: true }
    )
    expect(settledOff.map((r) => [r.agent, r.state, r.managedHooksPresent])).toEqual([
      ['cursor', 'not_installed', false],
      ['kimi', 'not_installed', false]
    ])
    expect(existsSync(cursorScriptPath)).toBe(true)
  })

  it('replaces agentHookConsent in store updates and flags consent rollback keys', () => {
    const state = getDefaultPersistedState(testHome)
    state.settings = {
      ...state.settings,
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'never',
      agentHookConsent: { claude: 'declined', cursor: 'declined' }
    }
    const updated = updateSettings(
      {
        state,
        bumpLocalWorktreeScanGeneration: () => {},
        removeRetainedBlob: () => {},
        scheduleSave: () => {},
        notifySettingsChanged: () => {}
      },
      agentHookMasterOnPatch()
    )
    expect(updated.agentHookPrompt).toBe('all')
    expect(updated.agentHookConsent).toEqual({})

    expect(shouldRollbackSettingsOnIndeterminate({ agentHookConsent: {} }, false)).toBe(true)
    expect(shouldRollbackSettingsOnIndeterminate({ agentHookPrompt: 'all' }, false)).toBe(true)
    expect(
      shouldRollbackSettingsOnIndeterminate(
        { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION },
        false
      )
    ).toBe(true)
    expect(shouldRollbackSettingsOnIndeterminate({ agentStatusHooksEnabled: true }, false)).toBe(
      false
    )
  })

  it('preserves WSL keepSharedEntries and Windows Grok peer hooks on explicit cleanup', async () => {
    // Ruling 10: remove first; when Claude fails (malformed settings.json) and Cursor succeeds, master stays on with Cursor declined and Claude still on with its error.
    cursorHookService.install()
    const malformedClaudeDir = join(testHome, '.claude')
    mkdirSync(malformedClaudeDir, { recursive: true })
    const malformedClaudeSettings = join(malformedClaudeDir, 'settings.json')
    writeFileSync(malformedClaudeSettings, '{ malformed claude settings', 'utf8')

    const partialCleanup = await cleanupManagedAgentHooks({ agents: ['cursor', 'claude'] })
    expect(partialCleanup.removedAgents).toEqual(['cursor'])
    expect(partialCleanup.failedAgents).toEqual(['claude'])
    expect(partialCleanup.statuses.find((s) => s.agent === 'claude')).toMatchObject({
      state: 'error',
      detail: 'Could not parse Claude settings.json'
    })
    expect(readFileSync(malformedClaudeSettings, 'utf8')).toBe('{ malformed claude settings')

    const partialSaved = agentHookMasterOffPatchFromResults(undefined, partialCleanup)
    expect(partialSaved).toEqual({
      agentHookPrompt: 'all',
      agentHookConsent: { cursor: 'declined' }
    })

    // Once Claude settings.json is valid and removed cleanly, master off commits 'never' with an empty map.
    writeFileSync(malformedClaudeSettings, '{}\n', 'utf8')
    const fullCleanup = await cleanupManagedAgentHooks({ agents: ['cursor', 'claude'] })
    expect(fullCleanup.failedAgents).toEqual([])
    expect(fullCleanup.removedAgents).toEqual(['claude', 'cursor'])
    expect(agentHookMasterOffPatchFromResults(partialSaved.agentHookConsent, fullCleanup)).toEqual({
      agentHookPrompt: 'never',
      agentHookConsent: {}
    })

    // WSL Host orcad keepSharedEntries keeps hooks on disk and reports retainedSharedAgents without failing off.
    cursorHookService.install()
    const cursorConfigPath = join(testHome, '.cursor', 'hooks.json')
    const cursorBefore = readFileSync(cursorConfigPath, 'utf8')
    const shared = await cleanupManagedAgentHooks({
      agents: ['cursor', 'kimi'],
      keepSharedEntries: true
    })
    expect(shared.retainedSharedAgents).toEqual(['cursor'])
    expect(shared.failedAgents).toEqual([])
    expect(shared.removedAgents).toEqual(['cursor', 'kimi'])
    expect(shared.statuses.map((s) => [s.agent, s.managedHooksPresent])).toEqual([
      ['cursor', true],
      ['kimi', false]
    ])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(cursorBefore)

    // Windows Grok peer protection: live peer keeps Grok config intact and reports retainedSharedAgents.
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const grokInstalled = grokHookService.install({ userInitiated: true })
    expect(grokInstalled.state).toBe('installed')
    const grokConfigPath = grokInstalled.configPath
    const grokBefore = readFileSync(grokConfigPath, 'utf8')
    const peerDir = join(testHome, '.orca', 'agent-hooks', 'grok-owners')
    mkdirSync(peerDir, { recursive: true })
    const peerToken = '11111111-1111-4111-8111-111111111111'
    const peerFile = join(peerDir, `owner-${peerToken}.json`)
    writeFileSync(peerFile, JSON.stringify({ token: peerToken, pid: process.pid }), 'utf8')

    const withPeer = await cleanupManagedAgentHooks({ agents: ['cursor', 'grok'] })
    expect(withPeer.retainedSharedAgents).toEqual(['grok'])
    expect(withPeer.statuses.map((s) => [s.agent, s.managedHooksPresent])).toEqual([
      ['cursor', false],
      ['grok', true]
    ])
    expect(readFileSync(grokConfigPath, 'utf8')).toBe(grokBefore)

    // Once the peer leaves, explicit cleanup removes Grok hooks cleanly.
    rmSync(peerFile, { force: true })
    const withoutPeer = await cleanupManagedAgentHooks({ agents: ['grok'] })
    expect(withoutPeer.retainedSharedAgents).toEqual([])
    expect(withoutPeer.statuses[0]?.managedHooksPresent).toBe(false)
    expect(existsSync(grokConfigPath)).toBe(false)
  })

  it('preserves existing-profile parity and stops Claude on consent-profile probe decline', async () => {
    cursorHookService.install()
    const scriptPath = getSharedManagedScriptPath(
      process.platform === 'win32' ? 'cursor-hook.cmd' : 'cursor-hook.sh'
    )
    writeFileSync(scriptPath, '#!/bin/sh\n# stale-cursor-script\n', 'utf8')

    let cursorCalls = 0
    const settings: { disabledTuiAgents: TuiAgent[] } = { disabledTuiAgents: ['cursor'] }
    const results = await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      shouldContinue: (agent) => {
        cursorCalls += 1
        return isAgentHookInstallEnabled(settings, agent)
      }
    })
    expect(results[0]?.skipReason).toBe('agent_disabled')
    expect(cursorCalls).toBe(0)
    expect(readFileSync(scriptPath, 'utf8')).not.toContain('stale-cursor-script')

    const fakeBin = join(testRoot, 'claude-bin')
    mkdirSync(fakeBin, { recursive: true })
    const fakeClaude = createFakeBin(fakeBin, 'claude')

    let liveConsent: AgentHookConsent = {}
    const liveSettings = () => ({
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'all' as const,
      agentHookConsent: liveConsent
    })
    vi.spyOn(claudeVersions, 'probeClaudeCliVersion').mockImplementation(async () => {
      liveConsent = { claude: 'declined' }
      return '2.1.0'
    })

    const probeRes = await installManagedAgentHooks(liveSettings(), {
      agents: ['claude'],
      consentActive: true,
      presenceByAgent: { claude: { state: 'found', executablePath: fakeClaude } },
      shouldContinue: (agent) => isAgentHookInstallEnabled(liveSettings(), agent, true)
    })
    expect(probeRes[0]?.state).toBe('skipped')
    expect(probeRes[0]?.skipReason).toBe('hooks_disabled')
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)

    const claudeEntry = MANAGED_AGENT_HOOK_INSTALLERS.find(([agent]) => agent === 'claude')
    expect((await claudeEntry?.[1]({ shouldContinue: () => false }))?.managedHooksPresent).toBe(
      false
    )
    expect(claudeHookService.install({ shouldContinue: () => false }).managedHooksPresent).toBe(
      false
    )
  })

  it('explicitly removes Claude Agent View across custom, login-shell, and profile homes while preserving malformed configs', async () => {
    const defaultClaude = join(testHome, '.claude')
    const customClaude = join(testHome, 'custom-claude')
    const loginShellClaude = join(testHome, 'login-shell-claude')
    const profileClaude = join(testHome, 'profile-claude')
    const malformedClaude = join(testHome, 'malformed-claude')
    for (const dir of [
      defaultClaude,
      customClaude,
      loginShellClaude,
      profileClaude,
      malformedClaude
    ]) {
      mkdirSync(dir, { recursive: true })
    }

    // Malformed default Claude settings.json blocks claudeHookService.remove() but not Agent View cleanup.
    const malformedSettingsText = '{ not valid json'
    writeFileSync(join(defaultClaude, 'settings.json'), malformedSettingsText, 'utf8')

    // Seed user keybindings + comments in customClaude, then install Agent View across all homes.
    writeFileSync(
      join(customClaude, 'keybindings.json'),
      `{\n  // User comment\n  "bindings": [{ "context": "Chat", "bindings": { "ctrl+a": "user:keep" } }]\n}\n`,
      'utf8'
    )
    for (const dir of [
      defaultClaude,
      customClaude,
      loginShellClaude,
      profileClaude,
      malformedClaude
    ]) {
      expect(installClaudeAgentView(join(dir, 'settings.json'))).toBe(true)
    }

    // Corrupt keybindings.json in malformedClaude after install so cleanup must preserve it and report unresolved.
    const malformedKeybindingsText = '{ broken keybindings'
    writeFileSync(join(malformedClaude, 'keybindings.json'), malformedKeybindingsText, 'utf8')

    // claudeHookService.remove() preserves malformed settings.json and reports error.
    const claudeRemove = claudeHookService.remove()
    expect(claudeRemove.state).toBe('error')
    expect(readFileSync(join(defaultClaude, 'settings.json'), 'utf8')).toBe(malformedSettingsText)

    // Fresh service (simulating after restart) with no tracked configs still resolves login-shell + custom + profiles.
    const service = new ClaudeAgentViewService(testRoot, {
      reconcileConfig: reconcileClaudeAgentViewConfig,
      ensurePlugin: async () => 'plugin',
      listProfiles: async () => [profileClaude, malformedClaude],
      loginEnv: async () => ({ CLAUDE_CONFIG_DIR: loginShellClaude }),
      claudeOnPath: async () => true,
      consentActive: true
    })
    const offSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'never' as const,
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: customClaude } }
    }

    // Standard reconcile() bails early on denial; explicit remove() cleans every valid home and reports unresolved.
    await service.reconcile(offSettings)
    expect(
      claudeAgentViewChord(readFileSync(join(customClaude, 'keybindings.json'), 'utf8'))
    ).toBeDefined()

    const cleanup = await service.remove(offSettings)
    expect(cleanup.unresolved).toEqual([
      {
        configPath: join(malformedClaude, 'keybindings.json'),
        detail: 'Could not parse Claude keybindings.json; left unchanged.'
      }
    ])
    expect(readFileSync(join(malformedClaude, 'keybindings.json'), 'utf8')).toBe(
      malformedKeybindingsText
    )
    expect(
      JSON.parse(readFileSync(join(malformedClaude, 'orca-agent-view.json'), 'utf8'))
    ).toMatchObject({ cleanupPending: true })
    for (const dir of [defaultClaude, customClaude, loginShellClaude, profileClaude]) {
      expect(
        claudeAgentViewChord(readFileSync(join(dir, 'keybindings.json'), 'utf8'))
      ).toBeUndefined()
    }
    const customAfter = readFileSync(join(customClaude, 'keybindings.json'), 'utf8')
    expect(customAfter).toContain('// User comment')
    expect(customAfter).toContain('"user:keep"')

    // Retrying enable after fixing malformed keybindings invalidates prior unresolved work and reinstalls cleanly.
    const onSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'all' as const,
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: customClaude } }
    }
    await service.reconcile(onSettings)
    // First enable hit malformedClaude -> unresolved -> key invalidated, so fixing + retrying installs it.
    writeFileSync(join(malformedClaude, 'keybindings.json'), '{ "bindings": [] }\n', 'utf8')
    writeFileSync(
      join(malformedClaude, 'orca-agent-view.json'),
      JSON.stringify({ owner: 'stablyai/orca/claude-agent-view', setup: 'pending' }),
      'utf8'
    )
    await service.reconcile(onSettings)
    expect(
      claudeAgentViewChord(readFileSync(join(malformedClaude, 'keybindings.json'), 'utf8'))
    ).toBeDefined()
  })

  it('prevents an in-flight Agent View reconcile from writing after explicit remove or denial', async () => {
    const calls: boolean[] = []
    const base = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
    let releaseLoginEnv: (() => void) | undefined
    let loginCalls = 0
    const service = new ClaudeAgentViewService(testRoot, {
      loginEnv: () => {
        loginCalls += 1
        if (loginCalls === 1) {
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
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })
    service.reconcile({ ...base, agentHookPrompt: 'all' })
    await Promise.resolve()
    const removePromise = service.remove({ ...base, agentHookPrompt: 'never' })
    releaseLoginEnv?.()
    await removePromise
    expect(calls.every((enabled) => enabled === false)).toBe(true)
    expect(calls.length).toBeGreaterThan(0)
    expect(service.read()).toBeUndefined()

    const sharedRemove = await service.remove(
      { ...base, agentHookPrompt: 'never' },
      { keepSharedEntries: true }
    )
    expect(sharedRemove).toEqual({ cleanedDirs: [], unresolved: [] })
  })
})
