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
  type AgentHookConsent
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

let testHome = ''

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => testHome || actual.homedir()
  }
})

import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks
} from './managed-agent-hook-controls'
import {
  clearManagedAgentHookOutcomes,
  mergeManagedAgentHookReport
} from './managed-agent-hook-status-report'
import { ClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'

const TEST_AGENTS: readonly AgentHookTarget[] = ['cursor', 'kimi']

function createFakeBin(dir: string, name: string): string {
  const fileName = process.platform === 'win32' ? `${name}.cmd` : name
  const binPath = join(dir, fileName)
  writeFileSync(binPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8')
  if (process.platform !== 'win32') {
    chmodSync(binPath, 0o755)
  }
  return binPath
}

describe('managed-agent-hook-controls consent enforcement', () => {
  let prevKimiCodeHome: string | undefined
  let overrides: Record<string, string>

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    testHome = mkdtempSync(join(tmpdir(), 'orca-hook-controls-consent-'))
    prevKimiCodeHome = process.env.KIMI_CODE_HOME
    delete process.env.KIMI_CODE_HOME
    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    overrides = {
      cursor: createFakeBin(binDir, 'cursor'),
      kimi: createFakeBin(binDir, 'kimi')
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
  })

  it('writes nothing and reports not_consented on an active recorded-new profile without consent', async () => {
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
      agentCmdOverrides: overrides
    }
    const results = await installManagedAgentHooks(settings, {
      agents: TEST_AGENTS,
      consentActive: true
    })

    expect(results.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'skipped', 'not_consented'],
      ['kimi', 'skipped', 'not_consented']
    ])
    // Neither pre-presence script refresh nor install touched disk.
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(sentinel)
    expect(existsSync(join(testHome, '.kimi-code'))).toBe(false)
    expect(existsSync(join(testHome, '.orca'))).toBe(false)

    const live: AgentHookInstallStatus[] = TEST_AGENTS.map((agent) => ({
      agent,
      state: 'not_installed',
      configPath: '',
      managedHooksPresent: false,
      detail: null
    }))
    const report = mergeManagedAgentHookReport(live, settings, true)
    expect(report.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'skipped', 'not_consented'],
      ['kimi', 'skipped', 'not_consented']
    ])
  })

  it('installs only granted agents on an active recorded-new profile and never removes denied ones', async () => {
    const kimiConsent: AgentHookConsent = { kimi: 'granted' }
    const grantedKimiSettings = {
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: kimiConsent,
      agentCmdOverrides: overrides
    }
    const partialInstall = await installManagedAgentHooks(grantedKimiSettings, {
      agents: TEST_AGENTS,
      consentActive: true
    })
    expect(partialInstall.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'skipped', 'not_consented'],
      ['kimi', 'installed', undefined]
    ])
    expect(existsSync(join(testHome, '.cursor'))).toBe(false)
    expect(existsSync(join(testHome, '.kimi-code', 'config.toml'))).toBe(true)

    // Seed cursor hooks while switch is off, then verify neither removal path removes an unconsented agent.
    await installManagedAgentHooks(
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentCmdOverrides: overrides },
      { agents: ['cursor'] }
    )
    const cursorConfigPath = join(testHome, '.cursor', 'hooks.json')
    const cursorBefore = readFileSync(cursorConfigPath, 'utf8')

    // Disabled-agent cleanup removes granted kimi but leaves unconsented cursor intact.
    await applyAgentStatusHooksEnabled(
      true,
      {
        ...grantedKimiSettings,
        disabledTuiAgents: ['cursor', 'kimi']
      },
      { agents: TEST_AGENTS, consentActive: true }
    )
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(cursorBefore)
    expect(readFileSync(join(testHome, '.kimi-code', 'config.toml'), 'utf8')).not.toContain(
      'kimi-hook'
    )

    // Global-off removal removes nothing when no target is consented.
    const offResults = await applyAgentStatusHooksEnabled(
      false,
      { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION, agentCmdOverrides: overrides },
      { agents: TEST_AGENTS, consentActive: true }
    )
    expect(offResults).toEqual([])
    expect(readFileSync(cursorConfigPath, 'utf8')).toBe(cursorBefore)
  })

  it('observes a queued disable between synchronous installers on existing profiles', async () => {
    let live = true
    const results = await installManagedAgentHooks(
      { agentCmdOverrides: overrides },
      {
        agents: TEST_AGENTS,
        shouldContinue: (agent) => {
          if (agent === 'cursor') {
            queueMicrotask(() =>
              queueMicrotask(() => {
                live = false
              })
            )
          }
          return live
        }
      }
    )
    expect(results.map((r) => [r.agent, r.state, r.skipReason])).toEqual([
      ['cursor', 'installed', undefined],
      ['kimi', 'skipped', 'hooks_disabled']
    ])
    expect(existsSync(join(testHome, '.kimi-code'))).toBe(false)
  })

  it('prevents a queued Agent View grant or disable cleanup from writing after a later denial', async () => {
    const calls: boolean[] = []
    const base = { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION }
    const service = new ClaudeAgentViewService(testHome, {
      loginEnv: async () => ({}),
      claudeOnPath: async () => true,
      listProfiles: async () => [],
      reconcileConfig: async (_path, enabled) => {
        calls.push(enabled)
      },
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })

    service.reconcile({ ...base, agentHookConsent: { claude: 'granted' } })
    await service.reconcile({ ...base, agentHookConsent: { claude: 'declined' } })
    expect(calls).toEqual([])
    expect(service.read()).toBeUndefined()

    service.reconcile({
      ...base,
      agentStatusHooksEnabled: false,
      agentHookConsent: { claude: 'granted' }
    })
    await service.reconcile({ ...base, agentHookConsent: { claude: 'declined' } })
    expect(calls).toEqual([])
    expect(service.read()).toBeUndefined()

    let releaseLoginEnv: (() => void) | undefined
    const inFlight = new ClaudeAgentViewService(testHome, {
      loginEnv: () =>
        new Promise((resolve) => {
          releaseLoginEnv = () => resolve({})
        }),
      claudeOnPath: async () => true,
      listProfiles: async () => [],
      reconcileConfig: async (_path, enabled) => {
        calls.push(enabled)
      },
      ensurePlugin: async () => 'plugin',
      consentActive: true
    })
    inFlight.reconcile({ ...base, agentHookConsent: { claude: 'granted' } })
    await Promise.resolve()
    const declined = inFlight.reconcile({ ...base, agentHookConsent: { claude: 'declined' } })
    releaseLoginEnv?.()
    await declined
    expect(calls).toEqual([])
    expect(inFlight.read()).toBeUndefined()
  })
})
