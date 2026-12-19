import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import path, { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_TARGETS,
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'

let testRoot = ''
let testHome = ''

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => testHome || actual.homedir()
  }
})

import { shouldRollbackSettingsOnIndeterminate } from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import {
  resolveAgentHookConsentDisplayPath,
  resolveAgentHookConsentTargetPath,
  shortenHomePath
} from './agent-hook-consent-offer'
import { installPluginAgentHooks, removePluginAgentHook } from './agent-hook-consent-plugins'
import { installManagedAgentHooks } from './managed-agent-hook-controls'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'KIMI_CODE_HOME',
  'HERMES_HOME',
  'COPILOT_HOME',
  'FACTORY_HOME_OVERRIDE',
  'PATH'
] as const

describe('1e-1a consent plugins, offer paths, and blind-check fixes', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-1e1a-'))
    testHome = join(testRoot, 'home')
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
    }
    process.env.HOME = testHome
    process.env.XDG_CONFIG_HOME = join(testHome, '.config')
    process.env.CODEX_HOME = join(testHome, '.codex')
    process.env.CLAUDE_CONFIG_DIR = join(testHome, '.claude')
    delete process.env.PI_CODING_AGENT_DIR
    delete process.env.ORCA_PI_SOURCE_AGENT_DIR
    delete process.env.OPENCODE_CONFIG_DIR
    delete process.env.KIMI_CODE_HOME
    delete process.env.HERMES_HOME
    delete process.env.COPILOT_HOME
    delete process.env.FACTORY_HOME_OVERRIDE
    process.env.PATH = join(testRoot, 'empty-bin')

    expect(process.env.HOME).toBe(testHome)
    expect(process.env.XDG_CONFIG_HOME).toBe(join(testHome, '.config'))
    expect(process.env.CODEX_HOME).toBe(join(testHome, '.codex'))
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(join(testHome, '.claude'))
    expect(process.env.PI_CODING_AGENT_DIR).toBeUndefined()
    expect(process.env.ORCA_PI_SOURCE_AGENT_DIR).toBeUndefined()
    expect(process.env.OPENCODE_CONFIG_DIR).toBeUndefined()
  })

  afterEach(() => {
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

  it('installs granted Pi, OpenCode, and OpenCode 2 canonically and removes only opencode without touching opencode2', async () => {
    const agentHookConsent: AgentHookConsent = {
      pi: 'granted',
      opencode: 'granted',
      opencode2: 'granted'
    }
    const settings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent
    }
    const rows = await installPluginAgentHooks(settings, {
      agents: ['pi', 'opencode', 'opencode2'],
      knownPresentAgents: ['pi', 'opencode', 'opencode2'],
      consentActive: true,
      shouldContinue: () => true,
      detectPresence: async () => ({})
    })
    expect(rows.map((row) => [row.agent, row.state, row.managedHooksPresent])).toEqual([
      ['pi', 'installed', true],
      ['opencode', 'installed', true],
      ['opencode2', 'installed', true]
    ])

    const piStatus = join(testHome, '.pi', 'agent', 'extensions', 'orca-agent-status.ts')
    const oc1Plugin = join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode-status.js')
    const oc2Plugin = join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode2-status.js')
    const oc1Tui = join(
      testHome,
      '.config',
      'opencode',
      'plugins',
      'orca-opencode-status-tui',
      'tui.js'
    )
    const oc2Tui = join(
      testHome,
      '.config',
      'opencode',
      'plugins',
      'orca-opencode2-status-tui',
      'tui.js'
    )
    expect(existsSync(piStatus)).toBe(true)
    expect(existsSync(oc1Plugin)).toBe(true)
    expect(existsSync(oc2Plugin)).toBe(true)
    expect(existsSync(oc1Tui)).toBe(true)
    expect(existsSync(oc2Tui)).toBe(true)

    const removed = await removePluginAgentHook('opencode', settings, { consentActive: true })
    expect(removed.state).toBe('not_installed')
    expect(removed.managedHooksPresent).toBe(false)
    expect(existsSync(oc1Plugin)).toBe(false)
    expect(existsSync(oc1Tui)).toBe(false)
    expect(existsSync(oc2Plugin)).toBe(true)
    expect(existsSync(oc2Tui)).toBe(true)
    expect(existsSync(piStatus)).toBe(true)
  })

  it('installs an alias-launched managed CLI via knownPresentAgents even when absent from PATH', async () => {
    const agentHookConsent: AgentHookConsent = { cursor: 'granted' }
    const settings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent
    }
    const withoutKnown = await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      consentActive: true
    })
    expect(withoutKnown[0]?.state).toBe('skipped')
    expect(withoutKnown[0]?.skipReason).toBe('cli_not_found')

    const withKnown = await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      knownPresentAgents: ['cursor'],
      consentActive: true
    })
    expect(withKnown[0]?.state).toBe('installed')
    expect(existsSync(join(testHome, '.cursor', 'hooks.json'))).toBe(true)
  })

  it('resolves all 28 target paths inside the isolated home and shortens home paths safely', () => {
    for (const target of AGENT_HOOK_CONSENT_TARGETS) {
      const fullPath = resolveAgentHookConsentTargetPath(target)
      expect(fullPath.length).toBeGreaterThan(0)
      expect(resolve(fullPath).startsWith(`${resolve(testHome)}${sep}`)).toBe(true)
      expect(resolveAgentHookConsentDisplayPath(target).startsWith(`~${sep}`)).toBe(true)
    }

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
    expect(shortenHomePath('\\\\server\\share\\file', 'C:\\Users\\alice', path.win32)).toBe(
      '\\\\server\\share\\file'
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
