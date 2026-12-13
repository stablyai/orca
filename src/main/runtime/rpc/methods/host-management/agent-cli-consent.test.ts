import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { createDefaultLocalOrcaProfile } from '../../../../../shared/orca-profiles/orca-profiles'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { createAgentCliAutoUpdate } from '../../../../agent-cli-update/agent-cli-auto-update'
import {
  getActiveAgentCliPolicy,
  initializeActiveTeamProfile
} from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../../persistence/persistence-test-harness'
import {
  registerAgentCliConsent,
  unregisterAgentCliConsent
} from '../../../host-runtime-capabilities'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { AGENT_CLI_UPDATE_METHODS } from './agent-cli-update'

const get = AGENT_CLI_UPDATE_METHODS.find((m) => m.name === 'agentCliUpdate.consentGet')!
const set = AGENT_CLI_UPDATE_METHODS.find((m) => m.name === 'agentCliUpdate.consentSet')!
const originalPlatform = process.platform
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'cli-consent-'))
  initializeActiveTeamProfile(testState.dir, createDefaultLocalOrcaProfile(1))
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function setup() {
  const store = createStore()
  const runtime = new OrcaRuntimeService(store)
  const owner: RpcContext = { runtime, caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
  const paired: RpcContext = {
    runtime,
    caller: { kind: 'paired-device', deviceId: 'd' },
    callerScope: { kind: 'runtime-paired', grants: [] },
    clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  }
  return { store, runtime, owner, paired }
}

it('rejects untrusted callers before consulting either consent handler’s store', async () => {
  const { store, runtime, owner, paired } = setup()
  registerAgentCliConsent(runtime, store)
  const sessionId = createOrcaSessionId(randomUUID)
  const blocked: RpcContext[] = [
    { ...owner, callerScope: undefined },
    { ...owner, callerScope: { kind: 'bot-share', botId: 'b', accountId: 'a', viewedBy: 'owner' } },
    { ...owner, plugin: { key: 'p', name: 'plugin' } },
    { ...owner, caller: { kind: 'local-cli' } },
    { ...paired, callerScope: { kind: 'runtime-paired', grants: [], browser: true } },
    { ...paired, clientKind: 'mobile' },
    { ...paired, clientCapabilities: [] },
    { ...paired, caller: { kind: 'paired-device', deviceId: 'd', agent: true } },
    {
      ...paired,
      orchestrationCaller: {
        address: 'a',
        terminalHandle: null,
        paneKey: null,
        sessionId,
        orcaSessionId: sessionId,
        workspaceId: 'w'
      }
    }
  ]
  const read = vi.spyOn(store, 'getSettings')
  for (const ctx of blocked) {
    expect(() => get.handler({}, ctx)).toThrow('desktop app')
    await expect(set.handler({ mode: 'off', expectedRevision: randomUUID() }, ctx)).rejects.toThrow(
      'desktop app'
    )
  }
  expect(read).not.toHaveBeenCalled()
})

it('tracks a Windows owner independently of installer support and fences stale paired saves', async () => {
  const { store, runtime, owner, paired } = setup()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  const advertised = () => runtime.getStatus().capabilities?.includes('agent-cli-consent.v1')
  expect(advertised()).toBe(false)
  registerAgentCliConsent(runtime, store)
  expect(advertised()).toBe(true)
  const initial = get.handler({}, owner)
  expect(initial).toMatchObject({ effective: 'remind', canAuto: false })
  await expect(
    set.handler({ mode: 'auto', expectedRevision: initial.revision }, paired)
  ).rejects.toThrow('unavailable')
  const saved = await set.handler({ mode: 'off', expectedRevision: initial.revision }, paired)
  expect(saved).toMatchObject({ effective: 'off', explicit: true })
  expect(store.getSettings().checkAgentCliUpdates).toBe(false)
  await expect(
    set.handler({ mode: 'remind', expectedRevision: initial.revision }, owner)
  ).rejects.toThrow('changed')
  await set.handler({ mode: 'remind', expectedRevision: saved.revision }, owner)
  const last = get.handler({}, owner)
  unregisterAgentCliConsent(runtime)
  expect(advertised()).toBe(false)
  registerAgentCliConsent(runtime, store)
  expect(get.handler({}, owner).revision).not.toBe(last.revision)
})

it('hides optimistic Auto from reads and admission through an indeterminate flush', async () => {
  const { store, runtime, owner } = setup()
  registerAgentCliConsent(runtime, store)
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  const pending = Promise.withResolvers<never>()
  vi.spyOn(store, 'updateSettingsAndFlush').mockImplementationOnce(async (updates, options) => {
    if (options?.shouldUpdate?.(store.getSettings())) {
      store.updateSettings(updates)
    }
    return pending.promise
  })
  const busy = vi.fn(() => true)
  const runner = createAgentCliAutoUpdate(store, busy, vi.fn())
  const save = set.handler(
    { mode: 'auto', expectedRevision: get.handler({}, owner).revision },
    owner
  )
  expect(store.getSettings().agentCliUpdateMode).toBe('auto')
  const blocked = async () => {
    expect(() => get.handler({}, owner)).toThrow('unavailable')
    expect(await runner.autoPlan()).toBeNull()
    expect(busy).not.toHaveBeenCalled()
  }
  await blocked()
  pending.reject(new Error('disk error'))
  await expect(save).rejects.toThrow('disk error')
  await blocked()
  runner.dispose()
})

it('treats a forced Auto conflicting with managed app updates as pending across admission and reads', async () => {
  const { store, runtime, owner } = setup()
  registerAgentCliConsent(runtime, store)
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    testState.dir,
    profile
  )({
    identity: cloud,
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: Date.now() + 60000,
    capabilities: {
      flags: { team_settings: true },
      refreshedAt: 1,
      receivedAt: Date.now(),
      refreshedAtSource: 'server',
      teamPolicy: { orgIds: ['o'], agentCliUpdateMode: 'auto', disableUpdates: true }
    }
  })
  expect(getActiveAgentCliPolicy()).toBe('pending')
  expect(get.handler({}, owner)).toMatchObject({
    policy: 'pending',
    effective: 'off',
    canAuto: false
  })
  const busy = vi.fn(() => true)
  const runner = createAgentCliAutoUpdate(store, busy, vi.fn())
  expect(await runner.autoPlan()).toBeNull()
  expect(busy).not.toHaveBeenCalled()
  runner.dispose()
})
