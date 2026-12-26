import { receiptStatus } from './status'
import { prepareAgentCliConsent } from '../../../../agent-cli-update/agent-cli-consent'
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
import { initializeActiveTeamProfile } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../../persistence/persistence-test-harness'
import { registerAgentCliConsent } from '../../../host-runtime-capabilities'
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
  const runner = vi.spyOn(runtime.parts.commands, 'agentCliAutoUpdate')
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

it.skipIf(process.platform === 'win32')(
  'recovers an uncertain Auto save when Auto becomes the default',
  async () => {
    const { runtime, store, owner } = setup()
    registerAgentCliConsent(runtime, store)
    store.updateSettings({ agentCliAutoUpdateDefault: { installedVersion: '1.0.0', startsAt: 1 } })
    await store.flushPendingOrThrowAsync()
    const initial = await get.handler({}, owner)
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      throw new ProfileStateWriterError('io', 'disk full', 'indeterminate')
    })
    await expect(
      set.handler({ mode: 'auto', expectedRevision: initial.revision }, owner)
    ).rejects.toThrow('disk full')
    store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
    const confirmed = await get.handler({}, owner)
    expect(confirmed).toMatchObject({ stored: 'auto', explicit: false })
    expect(confirmed.revision).not.toBe(initial.revision)
    await expect(
      set.handler({ mode: 'auto', expectedRevision: confirmed.revision }, owner)
    ).resolves.toMatchObject({ stored: 'auto', explicit: true })
    await closeTestStores()
    const saved = createStore().getSettings()
    expect(saved.agentCliUpdateMode).toBe('auto')
    expect(saved.agentCliAutoUpdateDefault).toBeUndefined()
  }
)
