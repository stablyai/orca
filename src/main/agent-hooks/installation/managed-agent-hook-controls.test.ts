import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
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
import * as grokOwners from '../../grok/grok-hook-owners'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX } from '../../grok/grok-hook-symlink-cleanup-marker'
import { ClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { reconcileClaudeAgentViewConfig } from '../../claude/agent-view/agent-view-config'
import { claudeAgentViewChord } from '../../claude/agent-view/agent-view-keybindings'
import * as agentViewInstall from '../../claude/agent-view/agent-view-install'
import { shouldRollbackSettingsOnIndeterminate } from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import { updateSettings } from '../../persistence/applying-settings/settings-update'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { runManagedAgentHookCleanup } from './managed-agent-hook-cleanup'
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
  let previousAppEnv: AppEnvironment
  let overrides: Record<string, string>

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    testRoot = mkdtempSync(join(tmpdir(), 'orca-hook-controls-consent-'))
    testHome = join(testRoot, 'home')
    mkdirSync(testHome, { recursive: true })
    previousAppEnv = getAppEnvironment()
    setAppEnvironment({
      ...previousAppEnv,
      getPath: (name) =>
        name === 'userData' ? join(testRoot, 'userData') : previousAppEnv.getPath(name)
    })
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
    setAppEnvironment(previousAppEnv)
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

  it('writes nothing on an unanswered treatment profile and keeps status reporting truthful', async () => {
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

    // A not_installed status with managedHooksPresent=true must never be masked as skipped.
    const live: AgentHookInstallStatus[] = [
      {
        agent: 'cursor',
        state: 'not_installed',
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
      ['cursor', 'not_installed', undefined],
      ['kimi', 'skipped', 'not_consented']
    ])

    // Treatment master 'all' with raw agentStatusHooksEnabled=false reports cli_not_found, not hooks_disabled.
    await installManagedAgentHooks(
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all',
        agentStatusHooksEnabled: false
      },
      {
        agents: ['kimi'],
        consentActive: true,
        presenceByAgent: { kimi: { state: 'missing' } }
      }
    )
    const treatmentOnReport = mergeManagedAgentHookReport(
      [
        {
          agent: 'kimi',
          state: 'not_installed',
          configPath: '',
          managedHooksPresent: false,
          detail: null
        }
      ],
      {
        agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
        agentHookPrompt: 'all',
        agentStatusHooksEnabled: false
      },
      true
    )
    expect(treatmentOnReport[0]).toMatchObject({ state: 'skipped', skipReason: 'cli_not_found' })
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

  it('reports truthful mixed, all-failed, missing-result, WSL keepSharedEntries, and Windows Grok early/late peer cleanup', async () => {
    // Mixed failure: Cursor clears, malformed Claude fails; master stays on with Cursor declined.
    cursorHookService.install()
    const malformedClaudeDir = join(testHome, '.claude')
    mkdirSync(malformedClaudeDir, { recursive: true })
    const malformedClaudeSettings = join(malformedClaudeDir, 'settings.json')
    writeFileSync(malformedClaudeSettings, '{ malformed claude settings', 'utf8')

    const partialCleanup = await cleanupManagedAgentHooks({ agents: ['cursor', 'claude'] })
    expect(partialCleanup.removedAgents).toEqual(['cursor'])
    expect(partialCleanup.failedAgents).toEqual(['claude'])
    expect(partialCleanup.retainedSharedAgents).toEqual([])
    expect(readFileSync(malformedClaudeSettings, 'utf8')).toBe('{ malformed claude settings')
    expect(agentHookMasterOffPatchFromResults(undefined, partialCleanup)).toEqual({
      agentHookPrompt: 'all',
      agentHookConsent: { cursor: 'declined' }
    })

    // All-failed: both Cursor and Claude malformed.
    const cursorConfigPath = join(testHome, '.cursor', 'hooks.json')
    writeFileSync(cursorConfigPath, '{bad', 'utf8')
    const allFailed = await cleanupManagedAgentHooks({ agents: ['cursor', 'claude'] })
    expect(allFailed.removedAgents).toEqual([])
    expect(allFailed.failedAgents).toEqual(['claude', 'cursor'])
    expect(agentHookMasterOffPatchFromResults(undefined, allFailed)).toEqual({
      agentHookPrompt: 'all',
      agentHookConsent: {}
    })

    // Missing result from remover is a failure, never a verified empty roster.
    const missing = await runManagedAgentHookCleanup(
      { agents: ['cursor', 'kimi'] },
      {
        removeSync: async () => [],
        removeAsync: async () => [],
        getStatuses: async () => []
      }
    )
    expect(missing.removedAgents).toEqual([])
    expect(missing.failedAgents).toEqual(['cursor', 'kimi'])
    expect(missing.statuses.every((s) => s.state === 'error')).toBe(true)

    // WSL keepSharedEntries with unreadable Cursor reports failure, never removed.
    const sharedBad = await cleanupManagedAgentHooks({
      agents: ['cursor'],
      keepSharedEntries: true
    })
    expect(sharedBad.removedAgents).toEqual([])
    expect(sharedBad.retainedSharedAgents).toEqual([])
    expect(sharedBad.failedAgents).toEqual(['cursor'])
    expect(agentHookMasterOffPatchFromResults(undefined, sharedBad)).toEqual({
      agentHookPrompt: 'all',
      agentHookConsent: {}
    })

    // WSL keepSharedEntries with valid installed Cursor + absent Kimi: Cursor retained (not removed), Kimi removed.
    writeFileSync(cursorConfigPath, '{}\n', 'utf8')
    cursorHookService.install()
    const cursorBefore = readFileSync(cursorConfigPath, 'utf8')
    const shared = await cleanupManagedAgentHooks({
      agents: ['cursor', 'kimi'],
      keepSharedEntries: true
    })
    expect(shared.retainedSharedAgents).toEqual(['cursor'])
    expect(shared.removedAgents).toEqual(['kimi'])
    expect(shared.failedAgents).toEqual([])
    expect(shared.statuses.find((s) => s.agent === 'cursor')?.detail).toBeTruthy()
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(cursorBefore)
    expect(agentHookMasterOffPatchFromResults(undefined, shared)).toEqual({
      agentHookPrompt: 'all',
      agentHookConsent: { kimi: 'declined' }
    })

    // Existing-user Grok symlink parity: non-consent switch-off writes no symlink marker and leaves opt-out intact.
    if (process.platform !== 'win32') {
      const targetDir = join(testRoot, 'grok-dotfiles')
      mkdirSync(targetDir, { recursive: true })
      const realGrokConfig = join(targetDir, 'orca-status.json')
      writeFileSync(realGrokConfig, '{}\n', 'utf8')
      const grokHooksDir = join(testHome, '.grok', 'hooks')
      mkdirSync(grokHooksDir, { recursive: true })
      const grokLink = join(grokHooksDir, 'orca-status.json')
      symlinkSync(realGrokConfig, grokLink)
      expect(grokHookService.install({ userInitiated: true }).state).toBe('installed')
      await applyAgentStatusHooksEnabled(false, {}, { agents: ['grok'] })
      expect(existsSync(`${grokLink}${GROK_SYMLINK_CLEANUP_MARKER_SUFFIX}`)).toBe(false)
      expect(grokHookService.install().state).toBe('not_installed')
      rmSync(grokLink, { force: true })
    }

    // Windows Grok peer protection: early peer AND late peer (shouldCommit) retain config and stay unresolved.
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

    const withEarlyPeer = await cleanupManagedAgentHooks({ agents: ['cursor', 'grok'] })
    expect(withEarlyPeer.retainedSharedAgents).toEqual(['grok'])
    expect(withEarlyPeer.removedAgents).toEqual(['cursor'])
    expect(withEarlyPeer.failedAgents).toEqual([])
    expect(readFileSync(grokConfigPath, 'utf8')).toBe(grokBefore)

    // Late peer arriving after beforeHold hits shouldCommit -> returns live installed status, retainedSharedAgents=['grok'].
    rmSync(peerFile, { force: true })
    const releaseSpy = vi
      .spyOn(grokOwners, 'releaseGrokHookOwnerAndCheckForPeers')
      .mockImplementationOnce(async () => {
        writeFileSync(peerFile, JSON.stringify({ token: peerToken, pid: process.pid }), 'utf8')
        return false
      })
    const withLatePeer = await cleanupManagedAgentHooks({ agents: ['grok'] })
    releaseSpy.mockRestore()
    expect(withLatePeer.retainedSharedAgents).toEqual(['grok'])
    expect(withLatePeer.removedAgents).toEqual([])
    expect(withLatePeer.failedAgents).toEqual([])
    expect(withLatePeer.statuses[0]).toMatchObject({
      state: 'installed',
      managedHooksPresent: true
    })
    expect(readFileSync(grokConfigPath, 'utf8')).toBe(grokBefore)

    rmSync(peerFile, { force: true })
    const withoutPeer = await cleanupManagedAgentHooks({ agents: ['grok'] })
    expect(withoutPeer.removedAgents).toEqual(['grok'])
    expect(withoutPeer.retainedSharedAgents).toEqual([])
    expect(existsSync(grokConfigPath)).toBe(false)
  })

  it('cleans and verifies managed Claude profile settings hooks while preserving user hooks', async () => {
    const profileHome = join(testRoot, 'userData', 'claude-profiles', 'acct-a', 'home')
    mkdirSync(profileHome, { recursive: true })
    const profileSettingsPath = join(profileHome, 'settings.json')
    writeFileSync(
      profileSettingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }]
        }
      }),
      'utf8'
    )
    expect(claudeHookService.install({ configDir: profileHome }).state).toBe('installed')
    expect(claudeHookService.getStatus({ configDir: profileHome }).managedHooksPresent).toBe(true)

    const cleaned = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(cleaned.removedAgents).toEqual(['claude'])
    expect(cleaned.failedAgents).toEqual([])
    expect(claudeHookService.getStatus({ configDir: profileHome })).toMatchObject({
      state: 'not_installed',
      managedHooksPresent: false
    })
    expect(readFileSync(profileSettingsPath, 'utf8')).toContain('echo user-hook')

    // Malformed profile settings.json prevents Claude from reporting removed.
    writeFileSync(profileSettingsPath, '{ malformed profile', 'utf8')
    const failed = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(failed.removedAgents).toEqual([])
    expect(failed.failedAgents).toEqual(['claude'])
    expect(readFileSync(profileSettingsPath, 'utf8')).toBe('{ malformed profile')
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

  it('removes Agent View across custom/trailing-space/login/profile homes, guards concurrent edits, and preserves broken markers', async () => {
    const defaultClaude = join(testHome, '.claude')
    const customClaude = join(testHome, 'work ')
    const siblingClaude = join(testHome, 'work')
    const loginShellClaude = join(testHome, 'login-shell-claude')
    const profileClaude = join(testHome, 'profile-claude')
    const malformedClaude = join(testHome, 'malformed-claude')
    for (const dir of [
      defaultClaude,
      customClaude,
      siblingClaude,
      loginShellClaude,
      profileClaude,
      malformedClaude
    ]) {
      mkdirSync(dir, { recursive: true })
    }

    writeFileSync(
      join(customClaude, 'keybindings.json'),
      `{\n  // User comment\n  "bindings": [{ "context": "Chat", "bindings": { "ctrl+a": "user:keep" } }]\n}\n`,
      'utf8'
    )
    for (const dir of [
      defaultClaude,
      customClaude,
      siblingClaude,
      loginShellClaude,
      profileClaude,
      malformedClaude
    ]) {
      expect(agentViewInstall.installClaudeAgentView(join(dir, 'settings.json'))).toBe(true)
    }

    const malformedKeybindingsText = '{ broken keybindings'
    writeFileSync(join(malformedClaude, 'keybindings.json'), malformedKeybindingsText, 'utf8')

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

    // Standard reconcile() bails early on denial; explicit remove() cleans "work " literally without touching sibling "work".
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
    for (const dir of [defaultClaude, customClaude, loginShellClaude, profileClaude]) {
      expect(
        claudeAgentViewChord(readFileSync(join(dir, 'keybindings.json'), 'utf8'))
      ).toBeUndefined()
    }
    // Sibling "work" was not targeted when custom dir was "work ".
    expect(
      claudeAgentViewChord(readFileSync(join(siblingClaude, 'keybindings.json'), 'utf8'))
    ).toBeDefined()
    const customAfter = readFileSync(join(customClaude, 'keybindings.json'), 'utf8')
    expect(customAfter).toContain('// User comment')
    expect(customAfter).toContain('"user:keep"')

    // Concurrent external edit to keybindings.json between read and write must NEVER be overwritten.
    const raceDir = join(testHome, 'race-claude')
    mkdirSync(raceDir, { recursive: true })
    expect(agentViewInstall.installClaudeAgentView(join(raceDir, 'settings.json'))).toBe(true)
    const raceBindings = join(raceDir, 'keybindings.json')
    const externalEdit = '{"bindings":[],"userEdit":1}\n'
    const origRead = agentViewInstall.readGuardedText
    let injected = false
    const readSpy = vi.spyOn(agentViewInstall, 'readGuardedText').mockImplementation(async (p) => {
      const snap = await origRead(p)
      if (!injected && p === raceBindings) {
        injected = true
        writeFileSync(raceBindings, externalEdit, 'utf8')
      }
      return snap
    })
    await reconcileClaudeAgentViewConfig(join(raceDir, 'settings.json'), false)
    readSpy.mockRestore()
    expect(readFileSync(raceBindings, 'utf8')).toBe(externalEdit)

    // Broken marker alongside legacy ownership must stay preserved and report unresolved.
    const brokenMarkerDir = join(testHome, 'broken-marker-claude')
    const legacyDir = join(brokenMarkerDir, 'skills', 'orca-agent-view', '.claude-plugin')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(
      join(legacyDir, 'orca-managed.json'),
      JSON.stringify({ owner: 'stablyai/orca/claude-agent-view' }),
      'utf8'
    )
    const brokenMarkerPath = join(brokenMarkerDir, 'orca-agent-view.json')
    writeFileSync(brokenMarkerPath, '{ broken marker', 'utf8')
    const brokenOutcome = await reconcileClaudeAgentViewConfig(
      join(brokenMarkerDir, 'settings.json'),
      false
    )
    expect(brokenOutcome).toMatchObject({ status: 'unresolved', path: brokenMarkerPath })
    expect(readFileSync(brokenMarkerPath, 'utf8')).toBe('{ broken marker')
  })

  it('enforces Agent View cancellation in both directions, discovery error reporting, and automatic-profile probe caching', async () => {
    const base = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
    const calls: boolean[] = []

    // Queued enable or disable followed by denial never writes.
    const queued = new ClaudeAgentViewService(testRoot, {
      loginEnv: async () => ({}),
      claudeOnPath: async () => true,
      listProfiles: async () => [],
      reconcileConfig: async (_path, enabled) => {
        calls.push(enabled)
      },
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })
    queued.reconcile({ ...base, agentHookPrompt: 'all' })
    await queued.reconcile({ ...base, agentHookPrompt: 'never' })
    queued.reconcile({ ...base, claudeSubagentNavigationEnabled: false, agentHookPrompt: 'all' })
    await queued.reconcile({ ...base, agentHookPrompt: 'never' })
    expect(calls).toEqual([])

    // remove(off) followed immediately by reconcile(off) completes cleanup; remove(off) interrupted by reconcile(on) reports unresolved.
    let releaseLogin: (() => void) | undefined
    let gateLogin = true
    const removedPaths: string[] = []
    const raceSvc = new ClaudeAgentViewService(testRoot, {
      loginEnv: () =>
        gateLogin
          ? new Promise((r) => {
              releaseLogin = () => r({})
            })
          : Promise.resolve({}),
      claudeOnPath: async () => true,
      listProfiles: async () => [],
      reconcileConfig: async (path, enabled) => {
        if (!enabled) {
          removedPaths.push(path)
        }
      },
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })
    const removeThenDeny = raceSvc.remove({ ...base, agentHookPrompt: 'never' })
    await Promise.resolve()
    void raceSvc.reconcile({ ...base, agentHookPrompt: 'never' })
    releaseLogin?.()
    const deniedResult = await removeThenDeny
    expect(deniedResult.unresolved).toEqual([])
    expect(removedPaths.length).toBeGreaterThan(0)

    const removeThenEnable = raceSvc.remove({ ...base, agentHookPrompt: 'never' })
    await Promise.resolve()
    const enablePromise = raceSvc.reconcile({ ...base, agentHookPrompt: 'all' })
    gateLogin = false
    releaseLogin?.()
    const interruptedResult = await removeThenEnable
    await enablePromise
    expect(interruptedResult.unresolved.length).toBeGreaterThan(0)

    // Discovery failure (e.g., EACCES on claude-profiles) is reported in unresolved, never empty success.
    const discoveryFailSvc = new ClaudeAgentViewService(testRoot, {
      loginEnv: async () => ({}),
      claudeOnPath: async () => true,
      listProfiles: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      },
      reconcileConfig: async () => ({ status: 'noop' }),
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })
    const discoveryResult = await discoveryFailSvc.remove({ ...base, agentHookPrompt: 'never' })
    expect(discoveryResult.unresolved.some((u) => u.detail.includes('EACCES'))).toBe(true)

    // Automatic profile with absent CLI caches key after 1 probe across 10 identical settings notifications; force:true retries.
    let probes = 0
    let listings = 0
    const cachedSvc = new ClaudeAgentViewService(testRoot, {
      loginEnv: async () => ({}),
      claudeOnPath: async () => {
        probes += 1
        return false
      },
      listProfiles: async () => {
        listings += 1
        return []
      },
      reconcileConfig: async () => ({ status: 'noop' }),
      ensurePlugin: async () => 'plugin',
      consentActive: false
    })
    for (let i = 0; i < 10; i++) {
      await cachedSvc.reconcile({ agentStatusHooksEnabled: true })
    }
    expect(probes).toBe(1)
    expect(listings).toBe(1)
    await cachedSvc.reconcile({ agentStatusHooksEnabled: true }, { force: true })
    expect(probes).toBe(2)
  })
})
