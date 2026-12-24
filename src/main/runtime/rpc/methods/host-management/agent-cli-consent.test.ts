import * as controller from '../../../../agent-cli-update/agent-cli-auto-update'
import { receiptStatus } from './status'
import { stripReceiptToken } from '../../../../ipc/runtime-environments/status/runtime-environment-status-owner'
import {
  startOrcadSchedulers,
  orcadSchedulersKeepHostBusy
} from '../../../../orcad/host-runtime/orcad-schedulers'
import * as paths from '../../../../orca-profiles/profile-storage-paths'
import { prepareAgentCliConsent } from '../../../../agent-cli-update/agent-cli-consent'
import { desktopRuntimeDispatchOptions } from '../../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { RpcDispatcher } from '../../dispatcher'
import { ProfileStateSqliteAuthority } from '../../../../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriterError } from '../../../../persistence/profile-state/writer/profile-state-writer-errors'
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

vi.mock('../../../../orcad/host-runtime/orcad-automations', () => ({
  startOrcadAutomations: vi.fn(),
  orcadAutomationsKeepHostBusy: () => false
}))
vi.mock('../../../../workspaces/cleanup/workspace-cleanup-runner-startup', () => ({
  startWorkspaceCleanupRunner: vi.fn()
}))
const receipts = AGENT_CLI_UPDATE_METHODS.find((m) => m.name === 'agentCliUpdate.autoReceipts')!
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
  vi.useRealTimers()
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
  const runner = vi.spyOn(runtime, 'agentCliAutoUpdate')
  for (const ctx of blocked) {
    expect(receiptStatus(ctx)).toEqual({})
    await expect(receipts.handler(undefined, ctx)).rejects.toThrow('desktop app')
    expect(() => get.handler({}, ctx)).toThrow('desktop app')
    await expect(set.handler({ mode: 'off', expectedRevision: randomUUID() }, ctx)).rejects.toThrow(
      'desktop app'
    )
  }
  expect(read).not.toHaveBeenCalled()
  expect(runner).not.toHaveBeenCalled()
})

it('tracks a Windows owner independently of installer support and fences stale paired saves', async () => {
  const { store, runtime, owner, paired } = setup()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  const advertised = () => runtime.getStatus().capabilities?.includes('agent-cli-consent.v1')
  expect(advertised()).toBe(false)
  registerAgentCliConsent(runtime, store)
  expect(advertised()).toBe(true)
  const read = vi.spyOn(runtime, 'readStoreInstallationId').mockResolvedValue('own-store')
  const initial = await get.handler({}, owner)
  expect(initial).toMatchObject({ installationId: 'own-store' })
  expect(await get.handler({}, paired)).not.toHaveProperty('installationId')
  expect(read).toHaveBeenCalledOnce()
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
  const last = await get.handler({}, owner)
  unregisterAgentCliConsent(runtime)
  expect(advertised()).toBe(false)
  registerAgentCliConsent(runtime, store)
  expect((await get.handler({}, owner)).revision).not.toBe(last.revision)
})

it('preserves a paired Off save when a prepared local Auto save resumes', async () => {
  const { store, runtime, owner, paired } = setup()
  registerAgentCliConsent(runtime, store)
  const save = prepareAgentCliConsent(store, { agentCliUpdateMode: 'auto' })
  const { revision } = await get.handler({}, paired)
  await set.handler({ mode: 'off', expectedRevision: revision }, paired)
  await expect(save()).rejects.toThrow('changed')
  expect((await get.handler({}, owner)).effective).toBe('off')
  expect(store.getSettings().checkAgentCliUpdates).toBe(false)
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
    { mode: 'auto', expectedRevision: (await get.handler({}, owner)).revision },
    owner
  )
  expect(store.getSettings().agentCliUpdateMode).toBe('auto')
  const blocked = async () => {
    await expect(get.handler({}, owner)).rejects.toThrow('unavailable')
    expect(await runner.autoPlan()).toBeNull()
    expect(busy).not.toHaveBeenCalled()
  }
  await blocked()
  pending.reject(new ProfileStateWriterError('io', 'disk error', 'indeterminate'))
  await expect(save).rejects.toThrow('disk error')
  await blocked()
  runner.dispose()
})

it('treats a forced Auto conflicting with managed app updates as pending across admission and reads', async () => {
  const { store, runtime, owner } = setup()
  registerAgentCliConsent(runtime, store)
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'u@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    testState.dir,
    profile
  )({
    identity: cloud,
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: 70_000,
    capabilities: {
      flags: { team_settings: true },
      refreshedAt: 1,
      receivedAt: 10_000,
      refreshedAtSource: 'server',
      teamPolicy: { orgIds: ['o'], agentCliUpdateMode: 'auto', disableUpdates: true }
    }
  })
  expect(getActiveAgentCliPolicy()).toBe('pending')
  expect(await get.handler({}, owner)).toMatchObject({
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

it('uses owner scope for both desktop backend unary consent calls', async () => {
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'backend')
  const { runtime, store, owner } = setup()
  registerAgentCliConsent(runtime, store)
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CLI_UPDATE_METHODS })
  const call = (method: string, params: unknown) =>
    dispatcher.dispatch(
      { id: 'desktop-ipc', authToken: 'desktop-ipc', method, params },
      desktopRuntimeDispatchOptions('desktop', new AbortController().signal, method)
    )
  const { revision } = await get.handler({}, owner)
  await expect(call(get.name, {})).resolves.toMatchObject({
    ok: true,
    result: { revision, canAuto: false }
  })
  await expect(call(set.name, { mode: 'off', expectedRevision: revision })).resolves.toMatchObject({
    ok: true,
    result: { effective: 'off' }
  })
})

it.each(['known-failure', 'indeterminate'] as const)(
  'reconciles a %s flush and accepts a fresh edit',
  async (outcome) => {
    const { runtime, store, owner } = setup()
    registerAgentCliConsent(runtime, store)
    store.updateSettings({ checkAgentCliUpdates: false })
    await store.flushPendingOrThrowAsync()
    const initial = await get.handler({}, owner)
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      throw new ProfileStateWriterError('io', 'disk full', outcome)
    })
    await expect(
      set.handler({ mode: 'remind', expectedRevision: initial.revision }, owner)
    ).rejects.toThrow('disk full')
    expect(store.getSettings().checkAgentCliUpdates).toBe(false)
    if (outcome === 'indeterminate') {
      vi.spyOn(
        ProfileStateSqliteAuthority.prototype,
        'assertCurrentRevision'
      ).mockImplementationOnce(() => {
        throw new Error('unreadable')
      })
      await expect(get.handler({}, owner)).rejects.toThrow('unavailable')
      await expect(
        set.handler({ mode: 'remind', expectedRevision: initial.revision }, owner)
      ).rejects.toThrow('unavailable')
    }
    const confirmed = await get.handler({}, owner)
    expect(confirmed.effective).toBe('off')
    expect(confirmed.revision).not.toBe(initial.revision)
    await expect(
      set.handler({ mode: 'remind', expectedRevision: confirmed.revision }, owner)
    ).resolves.toMatchObject({ effective: 'remind' })
  }
)

it('activates only after scheduler commitment and headless continuation, keeping timer-only hosts idle', async () => {
  const { runtime, store, owner, paired } = setup()
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(testState.dir)
  store.updateSettings({ agentCliUpdateMode: 'auto' })
  const service = runtime.agentCliAutoUpdate()
  const runner = await service.get()
  const activate = vi.spyOn(runner, 'activate')
  const cleanup: (() => void)[] = []
  const usage = { getAutomationRunUsage: vi.fn() }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1000 })
  try {
    expect(runtime.getStatus().capabilities).not.toContain('agent-cli-receipts.v1')
    expect(activate).not.toHaveBeenCalled()
    startOrcadSchedulers(runtime, store, { claudeUsage: usage, codexUsage: usage }, (fn) =>
      cleanup.push(fn)
    )
    expect(activate).not.toHaveBeenCalled()
    const before = vi.getTimerCount()
    runtime.structuredAgentSessionLaunchContinuation.start(undefined)
    await service.ready
    await vi.advanceTimersByTimeAsync(0)
    expect(activate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(before + 1)
    expect(orcadSchedulersKeepHostBusy(runtime, store)).toBe(false)
    vi.spyOn(runner, 'installing').mockReturnValueOnce(true)
    expect(orcadSchedulersKeepHostBusy(runtime, store)).toBe(true)
    expect(runtime.getStatus().capabilities).toContain('agent-cli-receipts.v1')
    const result = await receipts.handler(undefined, paired)
    expect(result.receipts).toEqual([])
    expect(receiptStatus(owner)).toEqual({ agentCliReceiptToken: result.token })
    expect(receiptStatus(paired)).toEqual(receiptStatus(owner))
    expect(runtime.getStatus()).not.toHaveProperty('agentCliReceiptToken')
    const status = { ...runtime.getStatus(), ...receiptStatus(paired) }
    stripReceiptToken({
      environmentId: 'remote',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    })
    expect(status).not.toHaveProperty('agentCliReceiptToken')
  } finally {
    cleanup.forEach((fn) => fn())
  }
})

it('replays pre-window installer state when desktop IPC attaches', async () => {
  const { runtime, store } = setup()
  const service = runtime.agentCliAutoUpdate()
  const create = vi.spyOn(controller, 'createAgentCliAutoUpdate')
  const handlers = new Map<string, () => unknown>()
  vi.doMock('electron', () => ({
    app: { getVersion: () => '1.0.0', once: vi.fn() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: (name: string, handler: () => unknown) => handlers.set(name, handler) }
  }))
  try {
    await service.get()
    const publish = create.mock.calls[0][2]
    const update = { agent: 'claude', targetVersion: '2.0.0' } as const
    publish({ ...update, status: 'running' })
    const { registerAgentCliAutoUpdate } =
      await import('../../../../ipc/settings/agent-cli-auto-update')
    registerAgentCliAutoUpdate(runtime, store)
    const read = handlers.get('agentCliAutoUpdate:getState')
    expect(read?.()).toEqual({ ...update, status: 'running' })
    publish({ ...update, status: 'succeeded' })
    expect(read?.()).toEqual({ ...update, status: 'succeeded' })
  } finally {
    service.dispose()
    vi.doUnmock('electron')
  }
})
