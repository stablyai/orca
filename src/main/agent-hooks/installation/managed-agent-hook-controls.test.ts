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
import * as loginShellEnv from '../../startup/shell-environment/login-shell-environment'
import { claudeHookService } from '../../claude/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { grokHookService } from '../../grok/hook-service'
import * as grokOwners from '../../grok/grok-hook-owners'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX } from '../../grok/grok-hook-symlink-cleanup-marker'
import { installClaudeAgentView } from '../../claude/agent-view/agent-view-install'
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

    // Missing result from remover or status verifier, or a remover claiming removed while disk still has hooks, stays unresolved.
    const missing = await runManagedAgentHookCleanup(
      { agents: ['cursor', 'kimi'] },
      {
        removeSync: async () => [],
        removeAsync: async () => [],
        getStatuses: async () => []
      }
    )
    expect(missing.pendingAgents).toEqual(['cursor', 'kimi'])
    expect(missing.removedAgents).toEqual([])
    expect(missing.failedAgents).toEqual(['cursor', 'kimi'])
    expect(missing.statuses.every((s) => s.state === 'error')).toBe(true)

    const unverified = await runManagedAgentHookCleanup(
      { agents: ['cursor', 'kimi'] },
      {
        removeSync: async () => [
          {
            agent: 'cursor',
            state: 'not_installed',
            configPath: cursorConfigPath,
            managedHooksPresent: false,
            detail: null
          },
          {
            agent: 'kimi',
            state: 'not_installed',
            configPath: '',
            managedHooksPresent: false,
            detail: null
          }
        ],
        getStatuses: async () => [
          {
            agent: 'cursor',
            state: 'installed',
            configPath: cursorConfigPath,
            managedHooksPresent: true,
            detail: null
          }
        ]
      }
    )
    expect(unverified.removedAgents).toEqual([])
    expect(unverified.failedAgents).toEqual(['cursor', 'kimi'])
    expect(unverified.statuses.find((s) => s.agent === 'cursor')?.detail).toBeTruthy()
    expect(unverified.statuses.find((s) => s.agent === 'kimi')?.state).toBe('error')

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

  it('verifies Claude default, managed profile, custom CLAUDE_CONFIG_DIR, and Agent View status without adding new writers', async () => {
    const defaultClaude = join(testHome, '.claude')
    mkdirSync(defaultClaude, { recursive: true })
    expect(claudeHookService.install().state).toBe('installed')
    expect(installClaudeAgentView(join(defaultClaude, 'settings.json'))).toBe(true)

    // Clean default-only install: main's remover clears hooks + Agent View and verification confirms gone.
    vi.spyOn(loginShellEnv, 'captureLoginShellEnvironment').mockResolvedValueOnce({
      status: 'captured',
      env: {}
    })
    const defaultClean = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(defaultClean.pendingAgents).toEqual(['claude'])
    expect(defaultClean.removedAgents).toEqual(['claude'])
    expect(defaultClean.failedAgents).toEqual([])

    // Managed Claude profile leftover: main's remover leaves profile settings.json untouched; consent cleanup reports unresolved.
    const profileHome = join(testRoot, 'userData', 'claude-profiles', 'acct-a', 'home')
    mkdirSync(profileHome, { recursive: true })
    const profileSettingsPath = join(profileHome, 'settings.json')
    expect(claudeHookService.install({ configDir: profileHome }).state).toBe('installed')
    const profileBefore = readFileSync(profileSettingsPath, 'utf8')

    // Legacy non-consent turn-off preserves main's exact behavior (leaves profile hooks installed).
    await applyAgentStatusHooksEnabled(false, {}, { agents: ['claude'] })
    expect(claudeHookService.getStatus({ configDir: profileHome }).state).toBe('installed')

    const profileLeftover = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(profileLeftover.removedAgents).toEqual([])
    expect(profileLeftover.failedAgents).toEqual(['claude'])
    expect(profileLeftover.statuses[0]?.detail).toMatch(/managed Claude profile/i)
    expect(readFileSync(profileSettingsPath, 'utf8')).toBe(profileBefore)

    // Malformed profile settings.json stays untouched and reports unresolved.
    writeFileSync(profileSettingsPath, '{ malformed profile', 'utf8')
    const malformedProfile = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(malformedProfile.removedAgents).toEqual([])
    expect(malformedProfile.failedAgents).toEqual(['claude'])
    expect(readFileSync(profileSettingsPath, 'utf8')).toBe('{ malformed profile')
    rmSync(profileSettingsPath, { force: true })

    // Custom CLAUDE_CONFIG_DIR (including literal trailing space) with hooks or Agent View reports unresolved without mutating it.
    const customClaude = join(testHome, 'work ')
    mkdirSync(customClaude, { recursive: true })
    expect(claudeHookService.install({ configDir: customClaude }).state).toBe('installed')
    const customBefore = readFileSync(join(customClaude, 'settings.json'), 'utf8')
    const customLeftover = await cleanupManagedAgentHooks({
      agents: ['claude'],
      launchSettings: { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: customClaude } } }
    })
    expect(customLeftover.removedAgents).toEqual([])
    expect(customLeftover.failedAgents).toEqual(['claude'])
    expect(customLeftover.statuses[0]?.detail).toMatch(/custom CLAUDE_CONFIG_DIR/i)
    expect(readFileSync(join(customClaude, 'settings.json'), 'utf8')).toBe(customBefore)

    rmSync(join(customClaude, 'settings.json'), { force: true })
    expect(installClaudeAgentView(join(customClaude, 'settings.json'))).toBe(true)
    const customViewLeftover = await cleanupManagedAgentHooks({
      agents: ['claude'],
      launchSettings: { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: customClaude } } }
    })
    expect(customViewLeftover.removedAgents).toEqual([])
    expect(customViewLeftover.failedAgents).toEqual(['claude'])
    expect(customViewLeftover.statuses[0]?.detail).toMatch(/Agent View.*custom CLAUDE_CONFIG_DIR/i)

    // Broken Agent View marker in default home leaves keybindings untouched and reports Agent View leftover unresolved.
    expect(installClaudeAgentView(join(defaultClaude, 'settings.json'))).toBe(true)
    const brokenMarkerPath = join(defaultClaude, 'orca-agent-view.json')
    writeFileSync(brokenMarkerPath, '{ broken marker', 'utf8')
    const viewLeftover = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(viewLeftover.removedAgents).toEqual([])
    expect(viewLeftover.failedAgents).toEqual(['claude'])
    expect(viewLeftover.statuses[0]?.detail).toMatch(/Agent View/i)
    expect(readFileSync(brokenMarkerPath, 'utf8')).toBe('{ broken marker')
  })

  it('keeps Claude unresolved when hooks remain in standard ~/.claude under a CLAUDE_CONFIG_DIR override or login-shell env is unknown', async () => {
    const standardClaude = join(testHome, '.claude')
    mkdirSync(standardClaude, { recursive: true })
    expect(claudeHookService.install().state).toBe('installed')
    const standardSettingsPath = join(standardClaude, 'settings.json')
    const standardBefore = readFileSync(standardSettingsPath, 'utf8')

    // Point CLAUDE_CONFIG_DIR at a clean override; standard ~/.claude still holds Orca hooks.
    process.env.CLAUDE_CONFIG_DIR = join(testHome, 'clean-override')
    const capturedSpy = vi
      .spyOn(loginShellEnv, 'captureLoginShellEnvironment')
      .mockResolvedValue({ status: 'captured', env: {} })
    const standardLeftover = await cleanupManagedAgentHooks({ agents: ['claude'] })
    capturedSpy.mockRestore()
    expect(standardLeftover.removedAgents).toEqual([])
    expect(standardLeftover.failedAgents).toEqual(['claude'])
    expect(standardLeftover.statuses[0]).toMatchObject({
      state: 'installed',
      managedHooksPresent: true
    })
    expect(standardLeftover.statuses[0]?.detail).toMatch(/~\/\.claude/)
    expect(readFileSync(standardSettingsPath, 'utf8')).toBe(standardBefore)

    // Even when every local Claude home is clean, an empty login-shell cache or discovery error stays unresolved.
    rmSync(standardSettingsPath, { force: true })
    const uncapturedLoginEnv = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(uncapturedLoginEnv.removedAgents).toEqual([])
    expect(uncapturedLoginEnv.failedAgents).toEqual(['claude'])
    expect(uncapturedLoginEnv.statuses[0]?.state).toBe('error')

    vi.spyOn(loginShellEnv, 'captureLoginShellEnvironment').mockRejectedValueOnce(
      new Error('login shell discovery failed')
    )
    const erroredLoginEnv = await cleanupManagedAgentHooks({ agents: ['claude'] })
    expect(erroredLoginEnv.removedAgents).toEqual([])
    expect(erroredLoginEnv.failedAgents).toEqual(['claude'])
    expect(erroredLoginEnv.statuses[0]?.state).toBe('error')
  })

  it('keeps Claude unresolved when an Orca Agent View binding is shadowed or an uncleaned ownership marker remains', async () => {
    const shadowedCustom = join(testHome, 'shadowed-view ')
    mkdirSync(shadowedCustom, { recursive: true })
    expect(installClaudeAgentView(join(shadowedCustom, 'settings.json'))).toBe(true)

    // Append a Chat null override for the same chord so the effective chord reader sees null.
    const keybindingsPath = join(shadowedCustom, 'keybindings.json')
    const parsed = JSON.parse(readFileSync(keybindingsPath, 'utf8')) as {
      bindings: { context: string; bindings: Record<string, string | null> }[]
    }
    const installedChord = Object.keys(parsed.bindings[0]?.bindings ?? {})[0]
    expect(installedChord).toBeTruthy()
    parsed.bindings.push({ context: 'Chat', bindings: { [installedChord!]: null } })
    writeFileSync(keybindingsPath, JSON.stringify(parsed, null, 2), 'utf8')

    const capturedSpy = vi
      .spyOn(loginShellEnv, 'captureLoginShellEnvironment')
      .mockResolvedValue({ status: 'captured', env: {} })
    const shadowedResult = await cleanupManagedAgentHooks({
      agents: ['claude'],
      launchSettings: { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: shadowedCustom } } }
    })
    expect(shadowedResult.removedAgents).toEqual([])
    expect(shadowedResult.failedAgents).toEqual(['claude'])
    expect(shadowedResult.statuses[0]).toMatchObject({
      state: 'installed',
      managedHooksPresent: true
    })
    expect(shadowedResult.statuses[0]?.detail).toMatch(/Agent View.*custom CLAUDE_CONFIG_DIR/i)

    // Removing keybindings.json still leaves the uncleaned ownership marker unresolved.
    rmSync(keybindingsPath, { force: true })
    const markerOnlyResult = await cleanupManagedAgentHooks({
      agents: ['claude'],
      launchSettings: { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: shadowedCustom } } }
    })
    capturedSpy.mockRestore()
    expect(markerOnlyResult.removedAgents).toEqual([])
    expect(markerOnlyResult.failedAgents).toEqual(['claude'])
    expect(markerOnlyResult.statuses[0]).toMatchObject({
      state: 'installed',
      managedHooksPresent: true
    })
    expect(markerOnlyResult.statuses[0]?.detail).toMatch(/Agent View.*custom CLAUDE_CONFIG_DIR/i)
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
  })
})
