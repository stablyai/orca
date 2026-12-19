import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { IpcHandleListener, IpcHandleRegistrar } from './lazy-ipc-handle-group'

let testRoot = ''
let testHome = ''
const tracked: { name: keyof typeof eventSchemas; props: unknown }[] = []

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testHome || actual.homedir() }
})

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

vi.mock('../telemetry/client', () => ({
  track: (name: keyof typeof eventSchemas, props: unknown) => {
    tracked.push({ name, props })
    return true
  }
}))

import {
  AgentHookConsentService,
  type AgentHookConsentStore
} from '../agent-hooks/installation/agent-hook-consent-service'
import { registerAgentHookConsentHandlers } from './agent-hook-consent'
import {
  AGENT_HOOK_CONSENT_IPC_CHANNELS,
  registerLazyAgentHookConsentHandlers
} from './register-core-handlers/lazy-rare-ipc-handlers'
import { sanitizeRendererSettingsUpdate } from './settings/renderer-settings-update'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR'
] as const

const LOCAL_ACTIVE = {
  agent_hook_consent_rollout_v1: 'unassigned',
  agent_hook_consent_active: true,
  host_kind: 'local'
} as const

function createRegistrar() {
  const map = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      map.set(channel, listener)
    }
  }
  const invoke = (channel: string, ...args: unknown[]): unknown => {
    const fn = map.get(channel)
    if (!fn) {
      throw new Error(`Channel not registered: ${channel}`)
    }
    return Reflect.apply(fn, undefined, [{}, ...args])
  }
  return { map, registrar, invoke }
}

function makeStore(initial: Partial<GlobalSettings> = {}): AgentHookConsentStore {
  const state = { settings: { ...getDefaultSettings(testHome), ...initial } }
  return {
    getSettings: () => state.settings,
    updateSettingsAndFlush: async (updates, options = {}) => {
      if (options.shouldUpdate && !options.shouldUpdate(state.settings)) {
        return state.settings
      }
      state.settings = { ...state.settings, ...updates }
      return state.settings
    },
    verifyPersistedRevision: async () => {}
  }
}

describe('agentHookConsent lazy IPC boundary and settings stripping', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    tracked.length = 0
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-ipc-'))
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

  it('registers nothing and strips nothing when the switch is off', () => {
    const store = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const { map, registrar } = createRegistrar()
    const loadModule = vi.fn()
    registerLazyAgentHookConsentHandlers(store, { registrar, loadModule })
    expect([...map.keys()]).toEqual([])
    expect(loadModule).not.toHaveBeenCalled()

    const patch: Partial<GlobalSettings> = {
      theme: 'dark',
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookPrompt: 'all',
      agentHookConsent: { cursor: 'granted' }
    }
    const untouched = sanitizeRendererSettingsUpdate(patch)
    expect(untouched.agentHookAdmission).toEqual(AGENT_HOOK_BIRTH_ADMISSION)
    expect(untouched.agentHookPrompt).toBe('all')
    expect(untouched.agentHookConsent).toEqual({ cursor: 'granted' })
    expect(tracked).toEqual([])

    const stripped = sanitizeRendererSettingsUpdate(patch, true)
    expect(stripped.theme).toBe('dark')
    expect('agentHookAdmission' in stripped).toBe(false)
    expect('agentHookPrompt' in stripped).toBe(false)
    expect('agentHookConsent' in stripped).toBe(false)
  })

  it('lazily loads on first invoke, validates untrusted renderer input, and classifies IPC failures once', async () => {
    const store = makeStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const lazy = createRegistrar()
    const loadSpy = vi.fn(async () => ({ registerAgentHookConsentHandlers }))
    registerLazyAgentHookConsentHandlers(store, {
      active: true,
      registrar: lazy.registrar,
      loadModule: loadSpy
    })
    expect([...lazy.map.keys()].sort()).toEqual([...AGENT_HOOK_CONSENT_IPC_CHANNELS].sort())
    expect(loadSpy).not.toHaveBeenCalled()
    expect(await lazy.invoke('agentHookConsent:read', {})).toMatchObject({ status: 'active' })
    expect(loadSpy).toHaveBeenCalledTimes(1)

    const failingLazy = createRegistrar()
    registerLazyAgentHookConsentHandlers(store, {
      active: true,
      registrar: failingLazy.registrar,
      loadModule: async () => {
        throw Object.assign(new Error('cannot load'), { code: 'ENOENT' })
      }
    })
    await expect(failingLazy.invoke('agentHookConsent:read', {})).rejects.toThrow('cannot load')
    expect(tracked).toEqual([
      { name: 'agent_hook_consent_error', props: { ...LOCAL_ACTIVE, stage: 'ipc', reason: 'io' } }
    ])

    tracked.length = 0
    const direct = createRegistrar()
    const service = new AgentHookConsentService(store, {
      active: true,
      detectPresence: async () => ({})
    })
    const spyOffer = vi.spyOn(service, 'offer')
    const spyAnswer = vi.spyOn(service, 'answer')
    registerAgentHookConsentHandlers(store, direct.registrar, { active: true, service })

    const cardCtx = { surface: 'desktop_card', launchSource: 'desktop' }
    const settingsCtx = { surface: 'settings', launchSource: 'desktop' }
    const invalidCases: [string, unknown[]][] = [
      ['agentHookConsent:read', [{ settings: {} }]],
      ['agentHookConsent:read', [{}, 'extra']],
      ['agentHookConsent:offer', [{ agent: 'cursor', configPath: '/etc/passwd' }]],
      [
        'agentHookConsent:offer',
        [{ agent: 'cursor', context: { surface: 'cli_prompt', launchSource: 'cli' } }]
      ],
      [
        'agentHookConsent:answer',
        [{ choice: 'install', agent: 'cursor', revision: 'r1', allowed: true, context: cardCtx }]
      ],
      [
        'agentHookConsent:answer',
        [
          {
            choice: 'install',
            agent: 'cursor',
            revision: 'r1',
            context: { surface: 'cli_non_interactive', launchSource: 'cli' }
          }
        ]
      ],
      [
        'agentHookConsent:answer',
        [{ choice: 'settings_remove', agent: 'cursor', revision: 'r1', context: cardCtx }]
      ],
      [
        'agentHookConsent:answer',
        [{ choice: 'settings_remove', agent: 'opencode', revision: 'r1', context: settingsCtx }]
      ]
    ]
    for (const [channel, args] of invalidCases) {
      expect(await direct.invoke(channel, ...args)).toEqual({
        status: 'error',
        error: { stage: 'ipc', code: 'invalid_request' }
      })
    }
    expect(spyOffer).not.toHaveBeenCalled()
    expect(spyAnswer).not.toHaveBeenCalled()
    expect(tracked).toHaveLength(invalidCases.length)
    for (const entry of tracked) {
      expect(entry.name).toBe('agent_hook_consent_error')
      expect(eventSchemas.agent_hook_consent_error.safeParse(entry.props).success).toBe(true)
      expect(entry.props).toMatchObject({ stage: 'ipc', reason: 'invalid_data' })
    }

    tracked.length = 0
    const broken = createRegistrar()
    registerAgentHookConsentHandlers(store, broken.registrar, {
      active: true,
      service: {
        read: async () => ({
          status: 'error',
          error: { stage: 'consent_read', code: 'read_failed' }
        }),
        offer: async () => {
          throw new Error('unexpected crash')
        },
        answer: async () => ({ status: 'inactive' })
      }
    })
    expect(await broken.invoke('agentHookConsent:read', {})).toEqual({
      status: 'error',
      error: { stage: 'consent_read', code: 'read_failed' }
    })
    expect(tracked).toEqual([])
    expect(
      await broken.invoke('agentHookConsent:offer', { agent: 'cursor', context: cardCtx })
    ).toEqual({
      status: 'error',
      error: { stage: 'ipc', code: 'unavailable' }
    })
    expect(tracked).toEqual([
      {
        name: 'agent_hook_consent_error',
        props: {
          ...LOCAL_ACTIVE,
          stage: 'ipc',
          reason: 'unknown',
          agent: 'cursor',
          surface: 'desktop_card',
          launch_source: 'desktop'
        }
      }
    ])
  })
})
