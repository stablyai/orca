import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentChoice,
  AgentHookConsentContext
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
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
} from './agent-hook-consent-telemetry'
import { initializeAgentHookConsentTelemetry } from './install-telemetry'

const CARD_CTX: AgentHookConsentContext = { surface: 'desktop_card', launchSource: 'desktop' }
const SETTINGS_CTX: AgentHookConsentContext = { surface: 'settings', launchSource: 'desktop' }
const LOCAL_ACTIVE = {
  agent_hook_consent_rollout_v1: 'treatment',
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
      return (state.settings = { ...state.settings, ...updates })
    },
    verifyPersistedRevision: async () => {}
  }
  return {
    store,
    setSettings: (u: Record<string, unknown>) => Object.assign(state.settings, u),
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

const errWithCode = (msg: string, code: string) => Object.assign(new Error(msg), { code })

async function offerRev(svc: AgentHookConsentService, agent: 'cursor' | 'opencode') {
  const offer = await svc.offer(agent, CARD_CTX)
  if (offer.status !== 'offer') {
    throw new Error(`expected ${agent} offer, got ${offer.status}`)
  }
  return offer.revision
}

const submit = (
  svc: AgentHookConsentService,
  choice: AgentHookConsentChoice,
  agent: 'cursor' | 'opencode',
  revision: string,
  context = CARD_CTX
) => svc.answer({ choice, agent, revision, context })

describe('agent hook consent telemetry emission', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    tracked.length = 0
    throwOnTrack = false
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-telemetry-'))
    testHome = join(testRoot, 'home')
    for (const [key, value] of [
      ['HOME', testHome],
      ['XDG_CONFIG_HOME', join(testHome, '.config')],
      ['CODEX_HOME', join(testHome, '.codex')],
      ['CLAUDE_CONFIG_DIR', join(testHome, '.claude')],
      ['PI_CODING_AGENT_DIR', join(testHome, '.pi', 'agent')],
      ['ORCA_PI_SOURCE_AGENT_DIR', join(testHome, '.pi', 'source-agent')],
      ['OPENCODE_CONFIG_DIR', join(testHome, '.config', 'opencode')]
    ] as const) {
      savedEnv.set(key, process.env[key])
      process.env[key] = value
      expect(process.env[key]).toBe(value)
    }
  })

  afterEach(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    savedEnv.clear()
    if (testRoot && resolve(testRoot).startsWith(`${resolve(tmpdir())}${sep}`)) {
      rmSync(testRoot, { recursive: true, force: true })
    }
    testRoot = ''
    testHome = ''
  })

  it('emits nothing off, classifies attempted install outcomes once with sanitized errno, and skips non-installs', async () => {
    const { store } = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    recordAgentHookConsentError(store.getSettings(), 'consent_write', new Error('disk full'))
    recordAgentHookConsentInstallOutcome(
      store.getSettings(),
      { agent: 'cursor', state: 'installed', managedHooksPresent: true, configPath: '~/.cursor' },
      undefined,
      CARD_CTX
    )
    expect(tracked).toEqual([])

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
      installManaged: async (_s, opts) =>
        (opts?.agents ?? []).flatMap((agent) => {
          if (agent === 'claude') {
            const denied = errWithCode(`EACCES: ${testHome}/.claude/settings.json`, 'EACCES')
            opts?.onInstallError?.('claude', denied)
            return [makeStatus('claude', 'error', { detail: denied.message })]
          }
          const preset = outcomes.get(agent)
          return preset ? [preset] : []
        }),
      removeManaged: async (opts) =>
        (opts?.agents ?? []).map((agent) => makeStatus(agent, 'not_installed'))
    })

    const pluginRev = await offerRev(svc, 'opencode')
    expect((await submit(svc, 'install', 'opencode', pluginRev)).status).toBe('answered')
    expect((await submit(svc, 'install', 'cursor', pluginRev)).status).toBe('stale')
    expect(tracked).toEqual([])

    const allResult = await submit(svc, 'install_all', 'cursor', await offerRev(svc, 'cursor'))
    expect(allResult.status).toBe('answered')
    for (const entry of tracked) {
      expect(eventSchemas[entry.name].safeParse(entry.props).success, entry.name).toBe(true)
    }
    const cardMeta = { ...LOCAL_ACTIVE, launch_source: 'desktop', surface: 'desktop_card' }
    const failed = (agent: string, failure_kind: string, error_message = 'unknown') => ({
      name: 'agent_hook_install_failed',
      props: { ...LOCAL_ACTIVE, agent, error_message, failure_kind }
    })
    const installed = (agent: string, extra: Record<string, string>) => ({
      name: 'agent_hook_install_result',
      props: { ...cardMeta, agent, ...extra }
    })
    expect(tracked).toEqual([
      failed('claude', 'permission', 'EACCES'),
      installed('codex', { result: 'installed', state: 'partial' }),
      installed('cursor', { result: 'installed', state: 'installed' }),
      failed('grok', 'partial'),
      failed('devin', 'parse'),
      installed('kimi', { result: 'skipped', skip_reason: 'cli_not_found' }),
      failed('muse', 'not_installed')
    ])

    tracked.length = 0
    if (allResult.status === 'answered') {
      const removed = await submit(
        svc,
        'settings_remove',
        'cursor',
        allResult.snapshot.revision,
        SETTINGS_CTX
      )
      expect(removed.status).toBe('answered')
      expect(tracked).toEqual([])
    }
  })

  it('emits consent_write/consent_read failures, dedupes corrupt reads, and ignores throwing track sinks', async () => {
    const mem = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const svc = new AgentHookConsentService(mem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) =>
        (opts?.agents ?? []).map((agent) => makeStatus(agent, 'installed'))
    })

    const consentErr = (props: Record<string, unknown>) => ({
      name: 'agent_hook_consent_error',
      props: { ...LOCAL_ACTIVE, ...props }
    })

    mem.setFailWrite(errWithCode('denied', 'EACCES'))
    expect(await submit(svc, 'install', 'cursor', await offerRev(svc, 'cursor'))).toEqual({
      status: 'error',
      error: { stage: 'consent_write', code: 'write_failed' }
    })
    expect(tracked).toEqual([
      consentErr({
        stage: 'consent_write',
        reason: 'permission',
        agent: 'cursor',
        surface: 'desktop_card',
        launch_source: 'desktop'
      })
    ])

    tracked.length = 0
    mem.setFailRead(errWithCode('io', 'EIO'))
    expect(await svc.read()).toEqual({
      status: 'error',
      error: { stage: 'consent_read', code: 'read_failed' }
    })
    mem.setFailRead(null)
    expect(tracked).toEqual([
      consentErr({
        agent_hook_consent_rollout_v1: 'unassigned',
        agent_hook_consent_active: false,
        stage: 'consent_read',
        reason: 'io'
      })
    ])

    tracked.length = 0
    mem.setSettings({ agentHookConsent: { cursor: 'maybe' } })
    expect((await svc.read()).status).toBe('active')
    expect((await svc.read()).status).toBe('active')
    expect(tracked).toEqual([consentErr({ stage: 'consent_read', reason: 'invalid_data' })])

    tracked.length = 0
    mem.setSettings({ agentHookConsent: undefined })
    const rev = await offerRev(svc, 'cursor')
    throwOnTrack = true
    expect((await submit(svc, 'install', 'cursor', rev)).status).toBe('answered')
    expect(tracked).toHaveLength(1)
    expect(eventSchemas[tracked[0].name].safeParse(tracked[0].props).success).toBe(true)

    tracked.length = 0
    throwOnTrack = false
    initializeAgentHookConsentTelemetry(
      {
        getSettings: () => ({
          agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'bogus' }
        })
      },
      true
    )
    expect(tracked).toEqual([
      {
        name: 'agent_hook_consent_error',
        props: {
          agent_hook_consent_rollout_v1: 'unassigned',
          agent_hook_consent_active: false,
          host_kind: 'local',
          stage: 'admission_read',
          reason: 'invalid_data'
        }
      }
    ])
  })
})
