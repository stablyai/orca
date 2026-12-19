import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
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

import * as claudeVersions from '../../claude/cli-capabilities/claude-hook-event-versions'
import { claudeHookService } from '../../claude/hook-service'
import { shouldRollbackSettingsOnIndeterminate } from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import { ORCA_MANAGED_EXTENSION_MARKER } from '../../pi/managed-extensions/titlebar-extension-service'
import {
  resolveAgentHookConsentDisplayPath,
  resolveAgentHookConsentTargetPath,
  resolveHermesDisplayHome,
  shortenHomePath
} from './agent-hook-consent-offer'
import { installPluginAgentHooks } from './agent-hook-consent-plugins'
import { installManagedAgentHooks } from './managed-agent-hook-controls'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'ORCA_PI_CODING_AGENT_DIR',
  'ORCA_OMP_SOURCE_AGENT_DIR',
  'ORCA_OMP_CODING_AGENT_DIR',
  'ORCA_PRIME_AGENT_SOURCE_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'LOCALAPPDATA',
  'APPDATA',
  'KIMI_CODE_HOME',
  'HERMES_HOME',
  'COPILOT_HOME',
  'FACTORY_HOME_OVERRIDE',
  'SHELL',
  'PATH'
] as const

const PINNED_ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'LOCALAPPDATA',
  'APPDATA'
] as const

function clearCustomPluginOverlayEnv(): void {
  delete process.env.PI_CODING_AGENT_DIR
  delete process.env.ORCA_PI_SOURCE_AGENT_DIR
  delete process.env.ORCA_OMP_SOURCE_AGENT_DIR
  delete process.env.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR
  delete process.env.PRIME_AGENT_CODING_AGENT_DIR
  delete process.env.PI_CONFIG_DIR
  delete process.env.OPENCODE_CONFIG_DIR
  delete process.env.ORCA_OPENCODE_CONFIG_DIR
  delete process.env.ORCA_OPENCODE_SOURCE_CONFIG_DIR
}

describe('1e-1a consent plugins, offer paths, and safety guards', () => {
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
    process.env.PI_CODING_AGENT_DIR = join(testRoot, 'redirected-pi')
    process.env.ORCA_PI_SOURCE_AGENT_DIR = join(testRoot, 'redirected-pi-source')
    process.env.OPENCODE_CONFIG_DIR = join(testRoot, 'redirected-opencode')
    process.env.LOCALAPPDATA = join(testRoot, 'LocalAppData')
    process.env.APPDATA = join(testRoot, 'AppData')
    process.env.SHELL = '/bin/zsh'
    process.env.PATH = join(testRoot, 'empty-bin')

    const resolvedRoot = resolve(testRoot)
    for (const key of PINNED_ENV_KEYS) {
      const val = process.env[key]
      expect(val).toBeTruthy()
      expect(resolve(val ?? '').startsWith(`${resolvedRoot}${sep}`)).toBe(true)
    }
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

  it('installs granted Pi, OpenCode, and OpenCode 2 canonically inside the isolated temp root', async () => {
    clearCustomPluginOverlayEnv()
    const agentHookConsent: AgentHookConsent = {
      pi: 'granted',
      opencode: 'granted',
      opencode2: 'granted'
    }
    const settings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent }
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

    const expectedPaths = [
      join(testHome, '.pi', 'agent', 'extensions', 'orca-agent-status.ts'),
      join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode-status.js'),
      join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode-status-tui', 'tui.js'),
      join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode2-status.js'),
      join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode2-status-tui', 'tui.js')
    ]
    const resolvedRoot = resolve(testRoot)
    for (const file of expectedPaths) {
      expect(resolve(file).startsWith(`${resolvedRoot}${sep}`)).toBe(true)
      expect(existsSync(file)).toBe(true)
    }
  })

  it('skips canonical writes when custom source overlays or overrides are active', async () => {
    const agentHookConsent: AgentHookConsent = {
      pi: 'granted',
      omp: 'granted',
      opencode: 'granted',
      opencode2: 'granted'
    }
    const settings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent }

    // Default beforeEach pins OPENCODE_CONFIG_DIR, PI_CODING_AGENT_DIR, and ORCA_PI_SOURCE_AGENT_DIR.
    const rows = await installPluginAgentHooks(settings, {
      agents: ['pi', 'omp', 'opencode', 'opencode2'],
      knownPresentAgents: ['pi', 'omp', 'opencode', 'opencode2'],
      consentActive: true,
      shouldContinue: () => true,
      detectPresence: async () => ({})
    })
    expect(rows.map((row) => [row.agent, row.state, row.skipReason])).toEqual([
      ['pi', 'skipped', 'hooks_disabled'],
      ['omp', 'skipped', 'hooks_disabled'],
      ['opencode', 'skipped', 'hooks_disabled'],
      ['opencode2', 'skipped', 'hooks_disabled']
    ])
    expect(existsSync(join(testHome, '.pi'))).toBe(false)
    expect(existsSync(join(testHome, '.omp'))).toBe(false)
    expect(existsSync(join(testHome, '.config', 'opencode'))).toBe(false)
    expect(existsSync(process.env.OPENCODE_CONFIG_DIR ?? '')).toBe(false)
    expect(existsSync(process.env.PI_CODING_AGENT_DIR ?? '')).toBe(false)

    // Matching inherited overlay + ORCA_OPENCODE_SOURCE_CONFIG_DIR also skips canonical writes.
    process.env.ORCA_OPENCODE_CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR
    process.env.ORCA_OPENCODE_SOURCE_CONFIG_DIR = join(testRoot, 'opencode-source')
    const inheritedRows = await installPluginAgentHooks(settings, {
      agents: ['opencode'],
      knownPresentAgents: ['opencode'],
      consentActive: true,
      shouldContinue: () => true,
      detectPresence: async () => ({})
    })
    expect(inheritedRows[0]?.state).toBe('skipped')
    expect(existsSync(join(testHome, '.config', 'opencode'))).toBe(false)
  })

  it('refuses unmarked files and symlinks, isolates partial Pi failures and throwing reporters, and re-checks permission per write', async () => {
    clearCustomPluginOverlayEnv()
    const pluginsDir = join(testHome, '.config', 'opencode', 'plugins')
    const oc1File = join(pluginsDir, 'orca-opencode-status.js')
    const oc1Tui = join(pluginsDir, 'orca-opencode-status-tui', 'tui.js')
    const oc2File = join(pluginsDir, 'orca-opencode2-status.js')
    const symlinkTarget = join(testRoot, 'outside-user-plugin.js')
    mkdirSync(pluginsDir, { recursive: true })
    writeFileSync(oc1File, '// user-authored opencode plugin\n')
    writeFileSync(symlinkTarget, '// ORCA_AGENT_HOOK_ symlink target\n')
    symlinkSync(symlinkTarget, oc2File)

    // Partial Pi failure: stale Orca-marked prefill file made read-only so write fails on file 2.
    const piExtDir = join(testHome, '.pi', 'agent', 'extensions')
    const piPrefill = join(piExtDir, 'orca-prefill.ts')
    mkdirSync(piExtDir, { recursive: true })
    writeFileSync(piPrefill, `// ${ORCA_MANAGED_EXTENSION_MARKER}\n// stale\n`)
    chmodSync(piPrefill, 0o444)

    const agentHookConsent: AgentHookConsent = {
      opencode: 'granted',
      opencode2: 'granted',
      pi: 'granted',
      'prime-agent': 'granted'
    }
    const settings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent }
    const rows = await installPluginAgentHooks(settings, {
      agents: ['opencode', 'opencode2', 'pi', 'prime-agent'],
      knownPresentAgents: ['opencode', 'opencode2', 'pi', 'prime-agent'],
      consentActive: true,
      shouldContinue: () => true,
      detectPresence: async () => ({}),
      onInstallError: () => {
        throw new Error('reporter boom')
      }
    })
    chmodSync(piPrefill, 0o644)

    expect(rows.map((r) => [r.agent, r.state, r.failureKind])).toEqual([
      ['opencode', 'error', 'write'],
      ['opencode2', 'error', 'write'],
      ['pi', 'error', 'write'],
      ['prime-agent', 'installed', undefined]
    ])
    // Neither unmarked file, TUI sibling, nor symlink target was overwritten.
    expect(readFileSync(oc1File, 'utf8')).toBe('// user-authored opencode plugin\n')
    expect(existsSync(oc1Tui)).toBe(false)
    expect(lstatSync(oc2File).isSymbolicLink()).toBe(true)
    expect(readFileSync(symlinkTarget, 'utf8')).toBe('// ORCA_AGENT_HOOK_ symlink target\n')
    // Later target still succeeded despite earlier failures and throwing reporter.
    expect(
      existsSync(join(testHome, '.prime', 'agent', 'extensions', 'orca-agent-status.ts'))
    ).toBe(true)

    // Per-write guard: true twice then false writes file 1, stops before file 2.
    let ompChecks = 0
    const ompRes = await installPluginAgentHooks(
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent: { omp: 'granted' } },
      {
        agents: ['omp'],
        knownPresentAgents: ['omp'],
        consentActive: true,
        shouldContinue: () => ++ompChecks <= 2,
        detectPresence: async () => ({})
      }
    )
    expect(ompRes[0]?.state).toBe('skipped')
    expect(ompRes[0]?.skipReason).toBe('hooks_disabled')
    expect(
      existsSync(join(testHome, '.omp', 'agent', 'extensions', 'orca-titlebar-spinner.ts'))
    ).toBe(true)
    expect(existsSync(join(testHome, '.omp', 'agent', 'extensions', 'orca-prefill.ts'))).toBe(false)
    expect(existsSync(join(testHome, '.omp', 'agent', 'extensions', 'orca-agent-status.ts'))).toBe(
      false
    )

    // Per-write guard for OpenCode: true twice then false writes tui.js, stops before server plugin.
    const ocStopXdg = join(testRoot, 'oc-stop-xdg')
    process.env.XDG_CONFIG_HOME = ocStopXdg
    let ocChecks = 0
    const ocStopRes = await installPluginAgentHooks(
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent: { opencode: 'granted' } },
      {
        agents: ['opencode'],
        knownPresentAgents: ['opencode'],
        consentActive: true,
        shouldContinue: () => ++ocChecks <= 2,
        detectPresence: async () => ({})
      }
    )
    expect(ocStopRes[0]?.state).toBe('skipped')
    expect(ocStopRes[0]?.skipReason).toBe('hooks_disabled')
    expect(
      existsSync(join(ocStopXdg, 'opencode', 'plugins', 'orca-opencode-status-tui', 'tui.js'))
    ).toBe(true)
    expect(existsSync(join(ocStopXdg, 'opencode', 'plugins', 'orca-opencode-status.js'))).toBe(
      false
    )
  })

  it('stops Claude install when declined during the version probe and honors writer shouldContinue', async () => {
    const fakeBin = join(testRoot, 'bin')
    mkdirSync(fakeBin, { recursive: true })
    const fakeClaude = join(fakeBin, 'claude')
    writeFileSync(fakeClaude, '#!/bin/sh\necho 2.1.0\n')
    chmodSync(fakeClaude, 0o755)
    process.env.PATH = fakeBin

    let allowed = true
    vi.spyOn(claudeVersions, 'probeClaudeCliVersion').mockImplementation(async () => {
      allowed = false
      return '2.1.0'
    })

    const settings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { claude: 'granted' } as const
    }
    const res = await installManagedAgentHooks(settings, {
      agents: ['claude'],
      consentActive: true,
      shouldContinue: () => allowed
    })
    expect(res[0]?.state).toBe('skipped')
    expect(res[0]?.skipReason).toBe('hooks_disabled')
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)

    // Direct writer guard also prevents writes.
    const direct = claudeHookService.install({ shouldContinue: () => false })
    expect(direct.managedHooksPresent).toBe(false)
    expect(existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json'))).toBe(false)
  })

  it('installs an alias-launched managed CLI via knownPresentAgents even when absent from PATH', async () => {
    const agentHookConsent: AgentHookConsent = { cursor: 'granted' }
    const settings = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentHookConsent }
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

  it('resolves all 28 target paths inside the isolated root, matches Windows legacy Hermes home, and shortens home paths safely', async () => {
    const resolvedRoot = resolve(testRoot)
    for (const target of AGENT_HOOK_CONSENT_TARGETS) {
      const fullPath = await resolveAgentHookConsentTargetPath(target)
      expect(fullPath.length).toBeGreaterThan(0)
      expect(resolve(fullPath).startsWith(`${resolvedRoot}${sep}`)).toBe(true)
    }

    clearCustomPluginOverlayEnv()
    for (const target of AGENT_HOOK_CONSENT_TARGETS) {
      expect((await resolveAgentHookConsentDisplayPath(target)).startsWith(`~${sep}`)).toBe(true)
    }

    // Windows legacy ~/.hermes wins when %LOCALAPPDATA%\hermes is absent and ~/.hermes exists.
    const winLegacy = await resolveHermesDisplayHome(undefined, {
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      directoryExists: async (candidate) => candidate === 'C:\\Users\\alice\\.hermes'
    })
    expect(winLegacy).toBe('C:\\Users\\alice\\.hermes')

    const winLocalAppData = await resolveHermesDisplayHome(undefined, {
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      directoryExists: async () => false
    })
    expect(winLocalAppData).toBe('C:\\Users\\alice\\AppData\\Local\\hermes')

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
