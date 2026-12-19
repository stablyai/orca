import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentContext } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { eventSchemas } from '../../../shared/telemetry/telemetry-event-registry'

let testRoot = ''
let testHome = ''
const tracked: { name: keyof typeof eventSchemas; props: unknown }[] = []
let throwOnTrack = false

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testHome || actual.homedir() }
})

vi.mock('../../telemetry/client', () => ({
  track: (name: keyof typeof eventSchemas, props: unknown) => {
    tracked.push({ name, props })
    if (throwOnTrack) {
      throw new Error('telemetry sink exploded')
    }
    return true
  }
}))

import { AgentHookConsentService, type AgentHookConsentStore } from './agent-hook-consent-service'
import {
  recordAgentHookConsentError,
  recordAgentHookConsentInstallOutcome
} from './install-telemetry'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR'
] as const

const CARD_CTX: AgentHookConsentContext = { surface: 'desktop_card', launchSource: 'desktop' }
const SETTINGS_CTX: AgentHookConsentContext = { surface: 'settings', launchSource: 'desktop' }
const LOCAL_ACTIVE = {
  agent_hook_consent_rollout_v1: 'unassigned',
  agent_hook_consent_active: true,
  host_kind: 'local'
} as const

function makeStore(initial: Partial<GlobalSettings> = {}) {
  const state = { settings: { ...getDefaultSettings(testHome), ...initial } }
  let failRead: Error | null = null
  let failWrite: Error | null = null
  const store: AgentHookConsentStore = {
    getSettings: () => {
      if (failRead) {
        throw failRead
      }
      return state.settings
    },
    updateSettingsAndFlush: async (updates, options = {}) => {
      if (options.shouldUpdate && !options.shouldUpdate(state.settings)) {
        return state.settings
      }
      if (failWrite) {
        const err = failWrite
        failWrite = null
        throw err
      }
      state.settings = { ...state.settings, ...updates }
      return state.settings
    },
    verifyPersistedRevision: async () => {}
  }
  return {
    store,
    setSettings: (updates: Record<string, unknown>) => {
      state.settings = Object.assign({}, state.settings, updates)
    },
    setFailRead: (err: Error | null) => {
      failRead = err
    },
    setFailWrite: (err: Error | null) => {
      failWrite = err
    }
  }
}

const makeStatus = (
  agent: AgentHookTarget,
  state: AgentHookInstallStatus['state'],
  extra: Partial<AgentHookInstallStatus> = {}
): AgentHookInstallStatus => ({
  agent,
  state,
  configPath: state === 'installed' || state === 'partial' ? join(testHome, `.${agent}`) : '',
  managedHooksPresent: state === 'installed',
  detail: null,
  ...extra
})

function assertAllTrackedMatchSchemas(): void {
  for (const entry of tracked) {
    expect(
      eventSchemas[entry.name].safeParse(entry.props).success,
      `${entry.name}: ${JSON.stringify(entry.props)}`
    ).toBe(true)
  }
}

describe('agent hook consent telemetry emission', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    tracked.length = 0
    throwOnTrack = false
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-telemetry-'))
    testHome = join(testRoot, 'home')
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key])
    }
    const pinned: Record<(typeof ENV_KEYS)[number], string> = {
      HOME: testHome,
      XDG_CONFIG_HOME: join(testHome, '.config'),
      CODEX_HOME: join(testHome, '.codex'),
      CLAUDE_CONFIG_DIR: join(testHome, '.claude'),
      PI_CODING_AGENT_DIR: join(testHome, '.pi', 'agent'),
      ORCA_PI_SOURCE_AGENT_DIR: join(testHome, '.pi', 'source-agent'),
      OPENCODE_CONFIG_DIR: join(testHome, '.config', 'opencode')
    }
    for (const key of ENV_KEYS) {
      process.env[key] = pinned[key]
      expect(process.env[key]).toBe(pinned[key])
    }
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

  it('emits nothing when the consent switch is off', async () => {
    const { store } = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const offSvc = new AgentHookConsentService(store)
    expect(await offSvc.read()).toEqual({ status: 'inactive' })
    expect(await offSvc.offer('cursor', CARD_CTX)).toEqual({ status: 'inactive' })
    recordAgentHookConsentError(store.getSettings(), 'consent_write', new Error('disk full'))
    recordAgentHookConsentInstallOutcome(
      store.getSettings(),
      { agent: 'cursor', state: 'installed', managedHooksPresent: true, configPath: '~/.cursor' },
      undefined,
      CARD_CTX
    )
    expect(tracked).toEqual([])
  })

  it('emits install_result once per attempted target, install_failed for failures, and nothing for non-installs', async () => {
    const { store } = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const outcomes = new Map<AgentHookTarget, AgentHookInstallStatus>([
      ['cursor', makeStatus('cursor', 'installed')],
      ['codex', makeStatus('codex', 'partial', { managedHooksPresent: true })],
      ['kimi', makeStatus('kimi', 'skipped', { skipReason: 'cli_not_found' })],
      ['devin', makeStatus('devin', 'error', { failureKind: 'parse' })],
      ['grok', makeStatus('grok', 'partial', { managedHooksPresent: false })],
      ['muse', makeStatus('muse', 'not_installed')]
    ])
    const svc = new AgentHookConsentService(store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) => {
        const rows: AgentHookInstallStatus[] = []
        for (const agent of opts?.agents ?? []) {
          if (agent === 'claude') {
            const denied = Object.assign(new Error(`EACCES: ${testHome}/.claude/settings.json`), {
              code: 'EACCES'
            })
            opts?.onInstallError?.('claude', denied)
            rows.push(makeStatus('claude', 'error', { detail: denied.message }))
            continue
          }
          const preset = outcomes.get(agent)
          if (preset) {
            rows.push(preset)
          }
        }
        return rows
      },
      removeManaged: async (opts) =>
        (opts?.agents ?? []).map((agent) => makeStatus(agent, 'not_installed'))
    })

    // Plugin record-only and stale answers emit zero install events.
    const pluginOffer = await svc.offer('opencode', CARD_CTX)
    expect(pluginOffer.status).toBe('offer')
    if (pluginOffer.status !== 'offer') {
      return
    }
    expect(
      (
        await svc.answer({
          choice: 'install',
          agent: 'opencode',
          revision: pluginOffer.revision,
          context: CARD_CTX
        })
      ).status
    ).toBe('answered')
    expect(
      (
        await svc.answer({
          choice: 'install',
          agent: 'cursor',
          revision: pluginOffer.revision,
          context: CARD_CTX
        })
      ).status
    ).toBe('stale')
    expect(tracked).toEqual([])

    const offer = await svc.offer('cursor', CARD_CTX)
    expect(offer.status).toBe('offer')
    if (offer.status !== 'offer') {
      return
    }
    const allResult = await svc.answer({
      choice: 'install_all',
      agent: 'cursor',
      revision: offer.revision,
      context: CARD_CTX
    })
    expect(allResult.status).toBe('answered')
    assertAllTrackedMatchSchemas()
    const cardMeta = { ...LOCAL_ACTIVE, launch_source: 'desktop', surface: 'desktop_card' }
    expect(tracked).toEqual([
      {
        name: 'agent_hook_install_failed',
        props: {
          ...LOCAL_ACTIVE,
          agent: 'claude',
          error_message: 'EACCES',
          failure_kind: 'permission'
        }
      },
      {
        name: 'agent_hook_install_result',
        props: { ...cardMeta, agent: 'codex', result: 'installed', state: 'partial' }
      },
      {
        name: 'agent_hook_install_result',
        props: { ...cardMeta, agent: 'cursor', result: 'installed', state: 'installed' }
      },
      {
        name: 'agent_hook_install_failed',
        props: { ...LOCAL_ACTIVE, agent: 'grok', error_message: 'unknown', failure_kind: 'partial' }
      },
      {
        name: 'agent_hook_install_failed',
        props: { ...LOCAL_ACTIVE, agent: 'devin', error_message: 'unknown', failure_kind: 'parse' }
      },
      {
        name: 'agent_hook_install_result',
        props: { ...cardMeta, agent: 'kimi', result: 'skipped', skip_reason: 'cli_not_found' }
      },
      {
        name: 'agent_hook_install_failed',
        props: {
          ...LOCAL_ACTIVE,
          agent: 'muse',
          error_message: 'unknown',
          failure_kind: 'not_installed'
        }
      }
    ])

    tracked.length = 0
    if (allResult.status === 'answered') {
      const removed = await svc.answer({
        choice: 'settings_remove',
        agent: 'cursor',
        revision: allResult.snapshot.revision,
        context: SETTINGS_CTX
      })
      expect(removed.status).toBe('answered')
      expect(tracked).toEqual([])
    }
  })

  it('emits consent_write on save failure, consent_read on invalid/failed reads, and stays best-effort when track throws', async () => {
    const mem = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const svc = new AgentHookConsentService(mem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) =>
        (opts?.agents ?? []).map((agent) => makeStatus(agent, 'installed'))
    })

    const offer = await svc.offer('cursor', CARD_CTX)
    expect(offer.status).toBe('offer')
    if (offer.status !== 'offer') {
      return
    }
    mem.setFailWrite(Object.assign(new Error('denied'), { code: 'EACCES' }))
    expect(
      await svc.answer({
        choice: 'install',
        agent: 'cursor',
        revision: offer.revision,
        context: CARD_CTX
      })
    ).toEqual({ status: 'error', error: { stage: 'consent_write', code: 'write_failed' } })
    expect(tracked).toEqual([
      {
        name: 'agent_hook_consent_error',
        props: {
          ...LOCAL_ACTIVE,
          stage: 'consent_write',
          reason: 'permission',
          agent: 'cursor',
          surface: 'desktop_card',
          launch_source: 'desktop'
        }
      }
    ])

    tracked.length = 0
    mem.setFailRead(Object.assign(new Error('io'), { code: 'EIO' }))
    expect(await svc.read()).toEqual({
      status: 'error',
      error: { stage: 'consent_read', code: 'read_failed' }
    })
    mem.setFailRead(null)
    expect(tracked).toEqual([
      {
        name: 'agent_hook_consent_error',
        props: {
          agent_hook_consent_rollout_v1: 'unassigned',
          agent_hook_consent_active: false,
          host_kind: 'local',
          stage: 'consent_read',
          reason: 'io'
        }
      }
    ])

    tracked.length = 0
    mem.setSettings({ agentHookConsent: { cursor: 'maybe' } })
    expect((await svc.read()).status).toBe('active')
    expect((await svc.read()).status).toBe('active')
    expect(tracked).toEqual([
      {
        name: 'agent_hook_consent_error',
        props: { ...LOCAL_ACTIVE, stage: 'consent_read', reason: 'invalid_data' }
      }
    ])

    tracked.length = 0
    mem.setSettings({ agentHookConsent: undefined })
    const cleanOffer = await svc.offer('cursor', CARD_CTX)
    expect(cleanOffer.status).toBe('offer')
    if (cleanOffer.status !== 'offer') {
      return
    }
    throwOnTrack = true
    expect(
      (
        await svc.answer({
          choice: 'install',
          agent: 'cursor',
          revision: cleanOffer.revision,
          context: CARD_CTX
        })
      ).status
    ).toBe('answered')
    expect(tracked).toHaveLength(1)
    assertAllTrackedMatchSchemas()
  })
})
