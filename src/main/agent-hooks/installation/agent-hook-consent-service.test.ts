import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  isAgentHookInstallAllowed
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookConsentContext } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

let testRoot = ''
let testHome = ''

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => testHome || actual.homedir() }
})

import {
  maskPendingConsentSettings,
  runSettingsFlush,
  type PendingConsentMask,
  type SwitchWrites
} from '../../persistence/loading-store/profile-preferences/settings-flush-rollback'
import { ProfileStateIndeterminateWriteError } from '../../persistence/profile-state/database/profile-state-write-transaction'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { AgentHookConsentService, type AgentHookConsentStore } from './agent-hook-consent-service'

const ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'ORCA_PI_SOURCE_AGENT_DIR',
  'OPENCODE_CONFIG_DIR',
  'HERMES_HOME'
] as const

const CARD_CTX: AgentHookConsentContext = { surface: 'desktop_card', launchSource: 'desktop' }
const SETTINGS_CTX: AgentHookConsentContext = { surface: 'settings', launchSource: 'desktop' }

function createTestStore(initial: Partial<GlobalSettings> = {}) {
  let failNextWrite: Error | null = null
  let heldFlush: {
    entered: PromiseWithResolvers<void>
    release: PromiseWithResolvers<void>
  } | null = null
  let verifyCalls = 0
  const persistedPatches: Partial<GlobalSettings>[] = []
  const ctx: {
    runtime: {
      state: { settings: GlobalSettings }
      runDurableMutation: Parameters<
        typeof runSettingsFlush
      >[0]['ctx']['runtime']['runDurableMutation']
    }
    switchWrites: SwitchWrites
    pendingConsent?: PendingConsentMask
  } = {
    runtime: {
      state: { settings: { ...getDefaultSettings(testHome), ...initial } },
      runDurableMutation: async (mutate) => {
        const mutation = mutate()
        if (mutation.persist === false) {
          return mutation.value
        }
        if (heldFlush) {
          const gate = heldFlush
          heldFlush = null
          gate.entered.resolve()
          await gate.release.promise
        }
        if (failNextWrite) {
          const error = failNextWrite
          failNextWrite = null
          if (
            mutation.rollback &&
            (mutation.rollbackOnIndeterminate ||
              profileStateWriterFailureOutcome(error) !== 'indeterminate')
          ) {
            mutation.rollback()
          }
          throw error
        }
        return mutation.value
      }
    },
    switchWrites: {}
  }

  const getSettings = () =>
    maskPendingConsentSettings(ctx.runtime.state.settings, ctx.pendingConsent)
  const store: AgentHookConsentStore = {
    getSettings,
    updateSettingsAndFlush: async (updates, options = {}) => {
      let applied = false
      const result = await runSettingsFlush({
        ctx,
        updates,
        options,
        apply: () => {
          applied = true
          ctx.runtime.state.settings = { ...ctx.runtime.state.settings, ...updates }
          return ctx.runtime.state.settings
        },
        notify: () => {},
        getSettings
      })
      if (applied) {
        persistedPatches.push(updates)
      }
      return result
    },
    verifyPersistedRevision: async () => {
      verifyCalls += 1
    }
  }

  return {
    store,
    persistedPatches,
    rawSettings: () => ctx.runtime.state.settings,
    holdNextFlush: () => {
      const gate = {
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>()
      }
      heldFlush = gate
      return gate
    },
    setFailNextWrite: (error: Error | null) => {
      failNextWrite = error
    },
    getVerifyCalls: () => verifyCalls,
    externalUpdate: (updates: Partial<GlobalSettings>) => {
      ctx.runtime.state.settings = { ...ctx.runtime.state.settings, ...updates }
    }
  }
}

describe('AgentHookConsentService state machine', () => {
  const savedEnv = new Map<string, string | undefined>()

  beforeEach(() => {
    testRoot = mkdtempSync(join(tmpdir(), 'orca-consent-service-'))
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
      OPENCODE_CONFIG_DIR: join(testHome, '.config', 'opencode'),
      HERMES_HOME: join(testHome, '.hermes')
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

  it('enforces durable visibility, path/env drift, presence gating, sibling recompute, races, restart retry, and plugin rules', async () => {
    // Existing profile and switch-off stay inactive without starting a birth proof.
    const existing = createTestStore()
    const existingSvc = new AgentHookConsentService(existing.store, { active: true })
    expect(await existingSvc.read()).toEqual({ status: 'inactive' })
    expect(await existingSvc.offer('cursor', CARD_CTX)).toEqual({ status: 'inactive' })
    expect(pendingAgentHookBirthProof()).toBeNull()

    const mem = createTestStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    expect(await new AgentHookConsentService(mem.store, { active: false }).read()).toEqual({
      status: 'inactive'
    })

    // Item 1: tentative settings mutated before flush commit are hidden from external writers, and rollback leaves nothing installed.
    const piInstalls: AgentHookTarget[] = []
    const piSvc = new AgentHookConsentService(mem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) => {
        piInstalls.push(...(opts?.agents ?? []))
        return []
      }
    })
    const piOffer = await piSvc.offer('pi', CARD_CTX)
    expect(piOffer.status).toBe('offer')
    if (piOffer.status !== 'offer') {
      return
    }
    const flushGate = mem.holdNextFlush()
    mem.setFailNextWrite(
      new ProfileStateIndeterminateWriteError(new Error('disk timeout'), new Error('uncertain'))
    )
    const pendingGrant = piSvc.answer({
      choice: 'install',
      agent: 'pi',
      revision: piOffer.revision,
      context: CARD_CTX
    })
    await flushGate.entered.promise
    expect(isAgentHookInstallAllowed(mem.rawSettings(), 'pi', true)).toBe(true)
    expect(isAgentHookInstallAllowed(mem.store.getSettings(), 'pi', true)).toBe(false)
    flushGate.release.resolve()
    expect((await pendingGrant).status).toBe('error')
    expect(isAgentHookInstallAllowed(mem.store.getSettings(), 'pi', true)).toBe(false)
    expect(piInstalls).toEqual([])
    expect((await piSvc.read()).status).toBe('active')
    expect(mem.getVerifyCalls()).toBe(1)

    // Item 2: agentDefaultEnv and process-env path drift invalidate an open offer.
    mem.externalUpdate({
      agentDefaultEnv: { hermes: { HERMES_HOME: join(testHome, 'hermes-a') } }
    })
    const hermesOffer = await piSvc.offer('hermes', CARD_CTX)
    expect(hermesOffer.status).toBe('offer')
    if (hermesOffer.status !== 'offer') {
      return
    }
    expect(hermesOffer.configPath).toContain('hermes-a')
    mem.externalUpdate({
      agentDefaultEnv: { hermes: { HERMES_HOME: join(testHome, 'hermes-b') } }
    })
    const driftedEnv = await piSvc.answer({
      choice: 'install',
      agent: 'hermes',
      revision: hermesOffer.revision,
      context: CARD_CTX
    })
    expect(driftedEnv.status).toBe('stale')
    if (driftedEnv.status === 'stale') {
      expect(driftedEnv.snapshot.revision).not.toBe(hermesOffer.revision)
    }
    mem.externalUpdate({ agentDefaultEnv: undefined })
    const hermesOffer2 = await piSvc.offer('hermes', CARD_CTX)
    expect(hermesOffer2.status).toBe('offer')
    if (hermesOffer2.status !== 'offer') {
      return
    }
    process.env.HERMES_HOME = join(testHome, 'hermes-c')
    const driftedProcessEnv = await piSvc.answer({
      choice: 'install',
      agent: 'hermes',
      revision: hermesOffer2.revision,
      context: CARD_CTX
    })
    expect(driftedProcessEnv.status).toBe('stale')
    expect(piInstalls).toEqual([])

    // Item 5: sibling detection discards stale results and recomputes after command override changes.
    let detectPass = 0
    const detectEntered = Promise.withResolvers<void>()
    const releaseDetect = Promise.withResolvers<void>()
    const siblingSvc = new AgentHookConsentService(mem.store, {
      active: true,
      detectPresence: async () => {
        detectPass += 1
        if (detectPass === 1) {
          detectEntered.resolve()
          await releaseDetect.promise
          return { kimi: { state: 'found' } }
        }
        return { kimi: { state: 'not_found' } }
      }
    })
    const siblingOfferPromise = siblingSvc.offer('cursor', CARD_CTX)
    await detectEntered.promise
    mem.externalUpdate({ agentCmdOverrides: { kimi: join(testHome, 'missing-kimi') } })
    releaseDetect.resolve()
    const siblingOffer = await siblingOfferPromise
    expect(detectPass).toBe(2)
    expect(siblingOffer.status).toBe('offer')
    if (siblingOffer.status === 'offer') {
      expect(siblingOffer.agents).toEqual(['cursor'])
    }

    // Item 3: only the agent named by a live launch offer gets knownPresentAgents; unrelated card or Settings does not.
    const seenKnown: (readonly AgentHookTarget[] | undefined)[] = []
    const gatingMem = createTestStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const gatingSvc = new AgentHookConsentService(gatingMem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) => {
        seenKnown.push(opts?.knownPresentAgents)
        return (opts?.agents ?? []).map((agent): AgentHookInstallStatus => ({
          agent,
          state: 'installed',
          configPath: join(testHome, `.${agent}`, 'hooks.json'),
          managedHooksPresent: true,
          detail: null
        }))
      }
    })
    const cursorLive = await gatingSvc.offer('cursor', CARD_CTX)
    expect(cursorLive.status).toBe('offer')
    if (cursorLive.status !== 'offer') {
      return
    }
    const unrelatedCard = await gatingSvc.answer({
      choice: 'install',
      agent: 'kimi',
      revision: cursorLive.revision,
      context: CARD_CTX
    })
    expect(unrelatedCard.status).toBe('answered')
    const settingsInstall = await gatingSvc.answer({
      choice: 'install',
      agent: 'codex',
      revision: unrelatedCard.status === 'answered' ? unrelatedCard.snapshot.revision : '',
      context: SETTINGS_CTX
    })
    expect(settingsInstall.status).toBe('answered')
    const cursorLive2 = await gatingSvc.offer('cursor', CARD_CTX)
    expect(cursorLive2.status).toBe('offer')
    if (cursorLive2.status !== 'offer') {
      return
    }
    const matchedCard = await gatingSvc.answer({
      choice: 'install',
      agent: 'cursor',
      revision: cursorLive2.revision,
      context: CARD_CTX
    })
    expect(matchedCard.status).toBe('answered')
    expect(seenKnown).toEqual([undefined, undefined, ['cursor']])

    // Run-only dismiss, serialized racing install_all vs card vs same-revision Settings remove, and Item 4 restart retry.
    const raceMem = createTestStore({
      agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
      agentHookConsent: { kimi: 'granted' },
      disabledTuiAgents: ['devin']
    })
    const installedManaged: AgentHookTarget[] = []
    const removedManaged: AgentHookTarget[] = []
    let failNextRemove = false
    const installerEntered = Promise.withResolvers<void>()
    const releaseInstaller = Promise.withResolvers<void>()
    let holdFirstInstall = true
    const makeRaceSvc = () =>
      new AgentHookConsentService(raceMem.store, {
        active: true,
        detectPresence: async () => ({}),
        installManaged: async (_s, opts) => {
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
        removeManaged: async (opts) => {
          const agents = opts?.agents ?? []
          removedManaged.push(...agents)
          const failed = failNextRemove
          failNextRemove = false
          return agents.map((agent): AgentHookInstallStatus => ({
            agent,
            state: failed ? 'error' : 'not_installed',
            configPath: join(testHome, `.${agent}`, 'hooks.json'),
            managedHooksPresent: failed,
            detail: failed ? 'EACCES' : null
          }))
        }
      })

    const dismissSvc = makeRaceSvc()
    const dismissOffer = await dismissSvc.offer('cursor', CARD_CTX)
    expect(dismissOffer.status).toBe('offer')
    if (dismissOffer.status !== 'offer') {
      return
    }
    expect(
      (
        await dismissSvc.answer({
          choice: 'dismiss',
          agent: 'cursor',
          revision: dismissOffer.revision,
          context: CARD_CTX
        })
      ).status
    ).toBe('answered')
    expect(raceMem.persistedPatches).toHaveLength(0)
    expect((await dismissSvc.offer('cursor', CARD_CTX)).status).toBe('closed')

    const raceSvc = makeRaceSvc()
    const raceOffer = await raceSvc.offer('cursor', CARD_CTX)
    expect(raceOffer.status).toBe('offer')
    if (raceOffer.status !== 'offer') {
      return
    }
    const r1 = raceSvc.answer({
      choice: 'install_all',
      agent: 'cursor',
      revision: raceOffer.revision,
      context: CARD_CTX
    })
    const r2 = raceSvc.answer({
      choice: 'install',
      agent: 'codex',
      revision: raceOffer.revision,
      context: CARD_CTX
    })
    const r3 = raceSvc.answer({
      choice: 'settings_remove',
      agent: 'kimi',
      revision: raceOffer.revision,
      context: SETTINGS_CTX
    })
    await installerEntered.promise
    releaseInstaller.resolve()
    const [a1, a2, a3] = await Promise.all([r1, r2, r3])
    expect(a1.status).toBe('answered')
    expect(a2.status).toBe('stale')
    expect(a3.status).toBe('stale')
    if (a2.status === 'stale' && a3.status === 'stale') {
      expect(a2.snapshot.prompt).toBe('all')
      expect(a2.snapshot.revision).not.toBe(raceOffer.revision)
      expect(a3.snapshot.prompt).toBe('all')
      expect(a3.snapshot.revision).not.toBe(raceOffer.revision)
    }
    expect(raceMem.persistedPatches).toEqual([{ agentHookPrompt: 'all' }])
    const expectedAll = AGENT_HOOK_TARGETS.filter((t) => t !== 'kimi' && t !== 'devin')
    expect(installedManaged).toEqual(expectedAll)
    expect(new Set(installedManaged).size).toBe(expectedAll.length)

    // Item 4: failed Settings remove survives restart so an explicit retry with a fresh revision succeeds.
    const beforeRemove = await raceSvc.read()
    expect(beforeRemove.status).toBe('active')
    if (beforeRemove.status !== 'active') {
      return
    }
    failNextRemove = true
    const failedRemove = await raceSvc.answer({
      choice: 'settings_remove',
      agent: 'cursor',
      revision: beforeRemove.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(failedRemove.status).toBe('answered')
    expect(isAgentHookInstallAllowed(raceMem.store.getSettings(), 'cursor', true)).toBe(false)
    expect(isAgentHookInstallAllowed(raceMem.store.getSettings(), 'codex', true)).toBe(true)

    const restartedSvc = makeRaceSvc()
    const afterRestart = await restartedSvc.read()
    expect(afterRestart.status).toBe('active')
    if (afterRestart.status !== 'active') {
      return
    }
    const patchCountBeforeRetry = raceMem.persistedPatches.length
    const retriedRemove = await restartedSvc.answer({
      choice: 'settings_remove',
      agent: 'cursor',
      revision: afterRestart.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(retriedRemove.status).toBe('answered')
    expect(removedManaged).toEqual(['cursor', 'cursor'])
    expect(raceMem.persistedPatches).toHaveLength(patchCountBeforeRetry)

    // Never preserves grants, never removes on refusal, and permits manual Settings grant.
    const neverMem = createTestStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const neverInstalls: AgentHookTarget[] = []
    const neverRemoves: AgentHookTarget[] = []
    const neverSvc = new AgentHookConsentService(neverMem.store, {
      active: true,
      detectPresence: async () => ({}),
      installManaged: async (_s, opts) => {
        neverInstalls.push(...(opts?.agents ?? []))
        return []
      },
      removeManaged: async (opts) => {
        neverRemoves.push(...(opts?.agents ?? []))
        return []
      }
    })
    const neverRead = await neverSvc.read()
    expect(neverRead.status).toBe('active')
    if (neverRead.status !== 'active') {
      return
    }
    const neverAns = await neverSvc.answer({
      choice: 'dont_ask_again',
      agent: 'kimi',
      revision: neverRead.snapshot.revision,
      context: CARD_CTX
    })
    expect(neverAns.status).toBe('answered')
    if (neverAns.status !== 'answered') {
      return
    }
    expect((await neverSvc.offer('cursor', CARD_CTX)).status).toBe('closed')
    expect(
      (
        await neverSvc.answer({
          choice: 'settings_remove',
          agent: 'cursor',
          revision: neverAns.snapshot.revision,
          context: SETTINGS_CTX
        })
      ).status
    ).toBe('stale')
    expect(neverRemoves).toEqual([])
    const manualGrant = await neverSvc.answer({
      choice: 'install',
      agent: 'kimi',
      revision: neverAns.snapshot.revision,
      context: SETTINGS_CTX
    })
    expect(manualGrant.status).toBe('answered')
    expect(neverInstalls).toEqual(['kimi'])
    expect(neverMem.store.getSettings().agentHookPrompt).toBe('never')
    expect(neverMem.store.getSettings().agentHookConsent).toEqual({ kimi: 'granted' })

    // Plugin agents record decision only without writing files and reject Settings removal as invalid.
    const ocOffer = await neverSvc.offer('opencode', CARD_CTX)
    expect(ocOffer.status).toBe('closed')
    const pluginMem = createTestStore({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
    const pluginSvc = new AgentHookConsentService(pluginMem.store, {
      active: true,
      detectPresence: async () => ({})
    })
    const opencodeOffer = await pluginSvc.offer('opencode', CARD_CTX)
    expect(opencodeOffer.status).toBe('offer')
    if (opencodeOffer.status !== 'offer') {
      return
    }
    expect(opencodeOffer.configPath).toBe('')
    const opencodeGrant = await pluginSvc.answer({
      choice: 'install',
      agent: 'opencode',
      revision: opencodeOffer.revision,
      context: CARD_CTX
    })
    expect(opencodeGrant.status).toBe('answered')
    if (opencodeGrant.status !== 'answered') {
      return
    }
    expect(opencodeGrant.rows).toEqual([])
    expect(
      existsSync(join(testHome, '.config', 'opencode', 'plugins', 'orca-opencode-status.js'))
    ).toBe(false)
    expect(
      await pluginSvc.answer({
        choice: 'settings_remove',
        agent: 'opencode',
        revision: opencodeGrant.snapshot.revision,
        context: SETTINGS_CTX
      })
    ).toEqual({ status: 'error', error: { stage: 'consent_write', code: 'invalid_request' } })
    expect(pluginMem.store.getSettings().agentHookConsent).toEqual({ opencode: 'granted' })
  })
})
