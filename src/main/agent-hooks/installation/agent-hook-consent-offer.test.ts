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
import path, { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  PLUGIN_AGENT_HOOK_CONSENT_TARGETS,
  isAgentHookInstallEnabled,
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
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
import { getSharedManagedScriptPath } from './scripts/managed-hook-script-path'
import { shouldRollbackSettingsOnIndeterminate } from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import {
  resolveAgentHookConsentDisplayPath,
  resolveAgentHookConsentTargetPath,
  resolveHermesDisplayHome,
  shortenHomePath
} from './agent-hook-consent-offer'
import { installManagedAgentHooks } from './managed-agent-hook-controls'
import { MANAGED_AGENT_HOOK_INSTALLERS } from './managed-agent-hook-registry'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'LOCALAPPDATA',
  'APPDATA',
  'GROK_HOME',
  'KIMI_CODE_HOME',
  'HERMES_HOME',
  'COPILOT_HOME',
  'FACTORY_HOME_OVERRIDE',
  'DSH_HOME',
  'JCODE_HOME',
  'ZCODE_CLI_SETTINGS_FILE',
  'SHELL',
  'PATH'
] as const

const PINNED_ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'LOCALAPPDATA',
  'APPDATA'
] as const

describe('1e-1a consent offer paths, parity, and managed guards', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-1e1a-'))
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
    process.env.LOCALAPPDATA = join(testHome, 'AppData', 'Local')
    process.env.APPDATA = join(testHome, 'AppData', 'Roaming')
    process.env.SHELL = '/bin/sh'
    process.env.PATH = join(testRoot, 'empty-bin')

    const resolvedRoot = resolve(testRoot)
    for (const key of PINNED_ENV_KEYS) {
      const val = process.env[key]
      expect(val).toBeTruthy()
      expect(resolve(val ?? '').startsWith(`${resolvedRoot}${sep}`)).toBe(true)
    }
    expect(process.env.PI_CODING_AGENT_DIR).toBeUndefined()
    expect(process.env.ORCA_PI_SOURCE_AGENT_DIR).toBeUndefined()
    expect(process.env.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  afterEach(() => {
    vi.restoreAllMocks()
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

  it('preserves existing-profile sweep behavior: refreshes disabled Cursor script and adds no extra callbacks', async () => {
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
    expect(results[0]?.state).toBe('skipped')
    expect(results[0]?.skipReason).toBe('agent_disabled')
    expect(cursorCalls).toBe(0)
    expect(readFileSync(scriptPath, 'utf8')).not.toContain('stale-cursor-script')

    // On an existing profile, knownPresentAgents is ignored and Claude probe triggers no extra callback.
    const cursorAbsent = await installManagedAgentHooks(
      {},
      { agents: ['cursor'], knownPresentAgents: ['cursor'] }
    )
    expect(cursorAbsent[0]?.skipReason).toBe('cli_not_found')

    const fakeBin = join(testRoot, 'bin')
    mkdirSync(fakeBin, { recursive: true })
    const fakeClaude = join(fakeBin, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    writeFileSync(fakeClaude, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
    if (process.platform !== 'win32') {
      chmodSync(fakeClaude, 0o755)
    }
    process.env.PATH = fakeBin
    vi.spyOn(claudeVersions, 'probeClaudeCliVersion').mockResolvedValue('2.1.0')

    let claudeCalls = 0
    const claudeRes = await installManagedAgentHooks(
      {},
      {
        agents: ['claude'],
        shouldContinue: () => {
          claudeCalls += 1
          return true
        }
      }
    )
    expect(claudeRes[0]?.state).toBe('installed')
    expect(claudeCalls).toBe(1)
  })

  it('stops Claude on consent-profile probe decline, enforces registry/writer guards, and isolates throwing callbacks', async () => {
    const fakeBin = join(testRoot, 'bin')
    mkdirSync(fakeBin, { recursive: true })
    const fakeClaude = join(fakeBin, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    writeFileSync(fakeClaude, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
    if (process.platform !== 'win32') {
      chmodSync(fakeClaude, 0o755)
    }
    process.env.PATH = fakeBin

    let liveConsent: AgentHookConsent = { claude: 'granted' }
    const liveSettings = () => ({
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: liveConsent
    })
    vi.spyOn(claudeVersions, 'probeClaudeCliVersion').mockImplementation(async () => {
      liveConsent = { claude: 'declined' }
      return '2.1.0'
    })

    const probeRes = await installManagedAgentHooks(liveSettings(), {
      agents: ['claude'],
      consentActive: true,
      shouldContinue: (agent) => isAgentHookInstallEnabled(liveSettings(), agent, true)
    })
    expect(probeRes[0]?.state).toBe('skipped')
    expect(probeRes[0]?.skipReason).toBe('hooks_disabled')
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)

    // Registry forwarding and direct writer guard both refuse to write when shouldContinue is false.
    const claudeEntry = MANAGED_AGENT_HOOK_INSTALLERS.find(([agent]) => agent === 'claude')
    expect(claudeEntry).toBeDefined()
    const regRes = await claudeEntry?.[1]({ shouldContinue: () => false })
    expect(regRes?.managedHooksPresent).toBe(false)
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)

    const direct = claudeHookService.install({ shouldContinue: () => false })
    expect(direct.managedHooksPresent).toBe(false)
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)

    // Throwing shouldContinue on a consent profile never rejects the sweep and isolates per agent.
    const reported: string[] = []
    const consentSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { claude: 'granted', cursor: 'granted' } satisfies AgentHookConsent
    }
    const throwRes = await installManagedAgentHooks(consentSettings, {
      agents: ['claude', 'cursor'],
      knownPresentAgents: ['cursor'],
      consentActive: true,
      onInstallError: (agent) => reported.push(agent),
      shouldContinue: (agent) => {
        if (agent === 'claude') {
          throw new Error('live settings boom')
        }
        return true
      }
    })
    expect(throwRes.map((r) => [r.agent, r.state])).toEqual([
      ['claude', 'error'],
      ['cursor', 'installed']
    ])
    expect(reported).toEqual(['claude'])
  })

  it('installs alias-launched managed CLIs on consent profiles, resolves offer paths with empty plugin paths, and flags consent rollback keys', async () => {
    const consentSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { cursor: 'granted' } satisfies AgentHookConsent
    }
    const withoutKnown = await installManagedAgentHooks(consentSettings, {
      agents: ['cursor'],
      consentActive: true
    })
    expect(withoutKnown[0]?.skipReason).toBe('cli_not_found')

    const withKnown = await installManagedAgentHooks(consentSettings, {
      agents: ['cursor'],
      knownPresentAgents: ['cursor'],
      consentActive: true
    })
    expect(withKnown[0]?.state).toBe('installed')
    expect(existsSync(join(testHome, '.cursor', 'hooks.json'))).toBe(true)

    const resolvedRoot = resolve(testRoot)
    for (const target of AGENT_HOOK_TARGETS) {
      const fullPath = await resolveAgentHookConsentTargetPath(target)
      expect(fullPath.length).toBeGreaterThan(0)
      expect(resolve(fullPath).startsWith(`${resolvedRoot}${sep}`)).toBe(true)
      expect((await resolveAgentHookConsentDisplayPath(target)).startsWith(`~${sep}`)).toBe(true)
    }
    for (const plugin of PLUGIN_AGENT_HOOK_CONSENT_TARGETS) {
      expect(await resolveAgentHookConsentTargetPath(plugin)).toBe('')
      expect(await resolveAgentHookConsentDisplayPath(plugin)).toBe('')
    }

    const winLegacy = await resolveHermesDisplayHome(undefined, {
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      directoryExists: async (candidate) => candidate === 'C:\\Users\\alice\\.hermes'
    })
    expect(winLegacy).toBe('C:\\Users\\alice\\.hermes')

    const winAppData = await resolveHermesDisplayHome(undefined, {
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      directoryExists: async () => false
    })
    expect(winAppData).toBe('C:\\Users\\alice\\AppData\\Local\\hermes')

    expect(shortenHomePath('/Users/alice', '/Users/alice', path.posix)).toBe('~')
    expect(shortenHomePath('/Users/alice/..config/a', '/Users/alice', path.posix)).toBe(
      '~/..config/a'
    )
    expect(shortenHomePath('/Users/alice2/.claude/settings.json', '/Users/alice', path.posix)).toBe(
      '/Users/alice2/.claude/settings.json'
    )
    expect(shortenHomePath('D:\\config\\settings.json', 'C:\\Users\\alice', path.win32)).toBe(
      'D:\\config\\settings.json'
    )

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
})
