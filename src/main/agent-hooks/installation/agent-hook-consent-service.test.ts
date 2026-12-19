import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  isAgentHookInstallAllowed,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentContext } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

let testRoot = ''
let testHome = ''

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => testHome || actual.homedir()
  }
})

import { ProfileStateIndeterminateWriteError } from '../../persistence/profile-state/database/profile-state-write-transaction'
import { AgentHookConsentService, type AgentHookConsentStore } from './agent-hook-consent-service'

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

function createMemoryStore(initial: Partial<GlobalSettings> = {}) {
  let settings: GlobalSettings = { ...getDefaultSettings(testHome), ...initial }
  let failNextWrite: Error | null = null
  let verifyCalls = 0
  const persistedPatches: Partial<GlobalSettings>[] = []

  const store: AgentHookConsentStore = {
    profileBornThisLoad: false,
    getSettings: () => settings,
    updateSettings: (updates) => {
      settings = { ...settings, ...updates }
      return settings
    },
    updateSettingsAndFlush: async (updates, options) => {
      if (options?.shouldUpdate && !options.shouldUpdate(settings)) {
        return settings
      }
      if (failNextWrite) {
        const error = failNextWrite
        failNextWrite = null
        throw error
      }
      persistedPatches.push(updates)
      settings = { ...settings, ...updates }
      return settings
    },
    verifyPersistedRevision: async () => {
      verifyCalls += 1
    }
  }

  return {
    store,
    persistedPatches,
    setFailNextWrite: (error: Error | null) => {
      failNextWrite = error
    },
    getVerifyCalls: () => verifyCalls,
    externalUpdate: (updates: Partial<GlobalSettings>) => {
      settings = { ...settings, ...updates }
    }
  }
}

describe('AgentHookConsentService state machine and plugin isolation', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-service-'))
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

  it('serializes racing answers, preserves run-only dismiss, supports never/manual grant/remove, restart restore, and save-failure rollback', async () => {
    const existingMem = createMemoryStore()
    const existingSvc = new AgentHookConsentService(existingMem.store, { active: true })
    expect(await existingSvc.read()).toEqual({ status: 'inactive' })
    expect(await existingSvc.offer('cursor', CARD_CTX)).toEqual({ status: 'inactive' })

    const mem = createMemoryStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const offSvc = new AgentHookConsentService(mem.store, { active: false })
    expect(await offSvc.read()).toEqual({ status: 'inactive' })

    const installedManaged: AgentHookConsentTarget[] = []
    const installedPlugins: AgentHookConsentTarget[] = []
    const removedManaged: AgentHookConsentTarget[] = []
    const installerEntered = Promise.withResolvers<void>()
    const releaseInstaller = Promise.withResolvers<void>()
    let holdFirstInstall = true

    const createService = () =>
      new AgentHookConsentService(mem.store, {
        active: true,
        detectPresence: async () => ({}),
        installManaged: async (_settings, opts) => {
          const agents = opts?.agents ?? []
          installedManaged.push(...agents)
          if (holdFirstInstall) {
            holdFirstInstall = false
            installerEntered.resolve()
            await releaseInstaller.promise
          }
          return agents.map((agent): AgentHookInstallStatus => ({
            agent,
            state: 'installed',
            configPath: join(testHome, `.${agent}`, 'hooks.json'),
            managedHooksPresent: true,
            detail: null
          }))
        },
        installPlugins: async (_settings, opts) => {
          installedPlugins.push(...opts.agents)
          return opts.agents.map((agent) => ({
            agent,
            state: 'installed',
            managedHooksPresent: true,
            configPath: ''
          }))
        },
        removeManaged: async (opts) => {
          const agents = opts?.agents ?? []
          removedManaged.push(...agents)
          return agents.map((agent): AgentHookInstallStatus => ({
            agent,
            state: 'not_installed',
            configPath: join(testHome, `.${agent}`, 'hooks.json'),
            managedHooksPresent: false,
            detail: null
          }))
        }
      })

    const svc = createService()

    // Dismiss is run-only: suppresses cursor for this run without writing, while restart asks again.
    const cursorOffer = await svc.offer('cursor', CARD_CTX)
    expect(cursorOffer.status).toBe('offer')
    if (cursorOffer.status !== 'offer') {
      return
    }
    const dismissRes = await svc.answer({
      choice: 'dismiss',
      agent: 'cursor',
      revision: cursorOffer.revision,
      context: CARD_CTX
    })
    expect(dismissRes.status).toBe('answered')
    expect(mem.persistedPatches).toHaveLength(0)
    expect((await svc.offer('cursor', CARD_CTX)).status).toBe('closed')
    expect((await createService().offer('cursor', CARD_CTX)).status).toBe('offer')

    // Race install_all against a second card answer and a Settings answer on the same revision.
    const freshSvc = createService()
    const offer = await freshSvc.offer('cursor', CARD_CTX)
    expect(offer.status).toBe('offer')
    if (offer.status !== 'offer') {
      return
    }
    const r1 = freshSvc.answer({
      choice: 'install_all',
      agent: 'cursor',
      revision: offer.revision,
      context: CARD_CTX
    })
    const r2 = freshSvc.answer({
      choice: 'install',
      agent: 'kimi',
      revision: offer.revision,
      context: CARD_CTX
    })
    const r3 = freshSvc.answer({
      choice: 'install',
      agent: 'cursor',
      revision: offer.revision,
      context: SETTINGS_CTX
    })
    await installerEntered.promise
    releaseInstaller.resolve()
    const [a1, a2, a3] = await Promise.all([r1, r2, r3])
    expect(a1.status).toBe('answered')
    expect(a2.status).toBe('stale')
    expect(a3.status).toBe('stale')
    expect(mem.persistedPatches).toEqual([{ agentHookPrompt: 'all' }])
    expect(new Set(installedManaged).size).toBe(installedManaged.length)
    expect(new Set(installedPlugins).size).toBe(installedPlugins.length)

    // External settings mutation rotates the derived revision automatically.
    const beforeExternal = await freshSvc.read()
    expect(beforeExternal.status).toBe('active')
    if (beforeExternal.status !== 'active') {
      return
    }
    mem.externalUpdate({ disabledTuiAgents: ['devin'] })
    const afterExternal = await freshSvc.read()
    expect(afterExternal.status).toBe('active')
    if (afterExternal.status !== 'active') {
      return
    }
    expect(afterExternal.snapshot.revision).not.toBe(beforeExternal.snapshot.revision)

    // Settings remove after grant removes only that agent and survives restart.
    const removeRes = await freshSvc.answer({
      choice: 'settings_remove',
      agent: 'cursor',
      revision: afterExternal.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(removeRes.status).toBe('answered')
    expect(removedManaged).toEqual(['cursor'])

    const restarted = createService()
    const restoredRead = await restarted.read()
    expect(restoredRead.status).toBe('active')
    if (restoredRead.status !== 'active') {
      return
    }
    expect(restoredRead.snapshot.prompt).toBe('all')
    expect(restoredRead.snapshot.consent).toEqual({ cursor: 'declined' })
    expect(isAgentHookInstallAllowed(mem.store.getSettings(), 'cursor', true)).toBe(false)
    expect(isAgentHookInstallAllowed(mem.store.getSettings(), 'kimi', true)).toBe(true)

    // Save failure starts no install and requires verified recovery on indeterminate writes.
    const neverMem = createMemoryStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const neverInstalls: AgentHookConsentTarget[] = []
    const neverSvc = new AgentHookConsentService(neverMem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) => {
        const agents = opts?.agents ?? []
        neverInstalls.push(...agents)
        return agents.map((agent) => ({
          agent,
          state: 'installed',
          configPath: '',
          managedHooksPresent: true,
          detail: null
        }))
      }
    })
    const o2 = await neverSvc.offer('kimi', CARD_CTX)
    expect(o2.status).toBe('offer')
    if (o2.status !== 'offer') {
      return
    }
    neverMem.setFailNextWrite(
      new ProfileStateIndeterminateWriteError(
        new Error('disk timeout'),
        new Error('rollback failed')
      )
    )
    const failedWrite = await neverSvc.answer({
      choice: 'install',
      agent: 'kimi',
      revision: o2.revision,
      context: CARD_CTX
    })
    expect(failedWrite.status).toBe('error')
    expect(neverInstalls).toEqual([])
    const recoveredRead = await neverSvc.read()
    expect(recoveredRead.status).toBe('active')
    expect(neverMem.getVerifyCalls()).toBe(1)
    if (recoveredRead.status !== 'active') {
      return
    }

    // Never then manual Settings grant leaves global never intact and installs only that agent.
    const neverRes = await neverSvc.answer({
      choice: 'dont_ask_again',
      agent: 'kimi',
      revision: recoveredRead.snapshot.revision,
      context: CARD_CTX
    })
    expect(neverRes.status).toBe('answered')
    expect(neverInstalls).toEqual([])
    expect((await neverSvc.offer('cursor', CARD_CTX)).status).toBe('closed')
    if (neverRes.status !== 'answered') {
      return
    }
    const manualGrant = await neverSvc.answer({
      choice: 'install',
      agent: 'kimi',
      revision: neverRes.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(manualGrant.status).toBe('answered')
    expect(neverInstalls).toEqual(['kimi'])
    expect(neverMem.store.getSettings().agentHookPrompt).toBe('never')
    expect(neverMem.store.getSettings().agentHookConsent).toEqual({ kimi: 'granted' })
  })

  it('installs granted OpenCode/OpenCode 2 through real plugin writers and rejects plugin Settings removal without changing files or state', async () => {
    const mem = createMemoryStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const observedErrors: unknown[] = []
    const svc = new AgentHookConsentService(mem.store, {
      active: true,
      detectPresence: async () => ({}),
      onInstallRow: (_row, err) => {
        if (err) {
          observedErrors.push(err)
        }
      }
    })

    const oc1Offer = await svc.offer('opencode', CARD_CTX)
    expect(oc1Offer.status).toBe('offer')
    if (oc1Offer.status !== 'offer') {
      return
    }
    const oc1Grant = await svc.answer({
      choice: 'install',
      agent: 'opencode',
      revision: oc1Offer.revision,
      context: CARD_CTX
    })
    expect(oc1Grant.status).toBe('answered')

    const oc2Offer = await svc.offer('opencode2', CARD_CTX)
    expect(oc2Offer.status).toBe('offer')
    if (oc2Offer.status !== 'offer') {
      return
    }
    const oc2Grant = await svc.answer({
      choice: 'install',
      agent: 'opencode2',
      revision: oc2Offer.revision,
      context: CARD_CTX
    })
    expect(oc2Grant.status).toBe('answered')
    if (oc2Grant.status !== 'answered') {
      return
    }

    const oc1Plugin = join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode-status.js')
    const oc2Plugin = join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode2-status.js')
    expect(existsSync(oc1Plugin)).toBe(true)
    expect(existsSync(oc2Plugin)).toBe(true)
    expect(observedErrors).toEqual([])

    const removeOc1 = await svc.answer({
      choice: 'settings_remove',
      agent: 'opencode',
      revision: oc2Grant.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(removeOc1).toEqual({
      status: 'error',
      error: { stage: 'consent_write', code: 'invalid_request' }
    })
    expect(existsSync(oc1Plugin)).toBe(true)
    expect(existsSync(oc2Plugin)).toBe(true)
    expect(mem.store.getSettings().agentHookConsent).toEqual({
      opencode: 'granted',
      opencode2: 'granted'
    })
  })
})
