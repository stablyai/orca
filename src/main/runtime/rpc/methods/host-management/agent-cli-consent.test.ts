import { receiptStatus } from './status'
import {
  answerAgentCliAutoUpdateCard,
  prepareAgentCliConsent
} from '../../../../agent-cli-update/agent-cli-consent'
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
import { agentCliAutoUpdate } from '../../../construction/runtime-agent-cli-auto-update'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { AGENT_CLI_UPDATE_METHODS } from './agent-cli-update'

vi.mock('../../../../orcad/host-runtime/orcad-automations', () => ({
  startOrcadAutomations: vi.fn(),
  orcadHasEnabledAutomation: () => false,
  isOrcadAutomationRunning: () => false
}))
vi.mock('../../../../workspaces/cleanup/workspace-cleanup-runner-startup', () => ({
  startWorkspaceCleanupRunner: vi.fn()
}))
vi.mock('../../../construction/runtime-agent-cli-auto-update', { spy: true })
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
  for (const ctx of blocked) {
    expect(receiptStatus(ctx)).toEqual({})
    await expect(receipts.handler(undefined, ctx)).rejects.toThrow('desktop app')
    expect(() => get.handler({}, ctx)).toThrow('desktop app')
    await expect(set.handler({ mode: 'off', expectedRevision: randomUUID() }, ctx)).rejects.toThrow(
      'desktop app'
    )
  }
  expect(read).not.toHaveBeenCalled()
  expect(agentCliAutoUpdate).not.toHaveBeenCalled()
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
  'requires a fresh Settings choice to confirm Auto after dismissing the default notice',
  async () => {
    const { store, runtime, owner } = setup()
    registerAgentCliConsent(runtime, store)
    store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
    const read = () => get.handler({}, owner)
    const confirm = (expectedRevision: string) =>
      set.handler({ mode: 'auto', expectedRevision }, owner)

    const initial = await read()
    expect(await answerAgentCliAutoUpdateCard(store, 'auto')).toEqual({ saved: true })
    await expect(confirm(initial.revision)).rejects.toThrow('changed')
    const dismissed = await read()
    expect(dismissed).toMatchObject({ stored: 'auto', effective: 'auto', explicit: false })
    expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')

    await prepareAgentCliConsent(store, { agentCliUpdateMode: 'auto' })()
    await expect(confirm(dismissed.revision)).rejects.toThrow('changed')
    const replayed = await read()
    expect(replayed.explicit).toBe(false)
    expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')

    const saved = await confirm(replayed.revision)
    expect(saved).toMatchObject({ stored: 'auto', effective: 'auto', explicit: true })
    expect(store.getSettings().agentCliAutoUpdateDefault).toBeUndefined()
    await expect(confirm(replayed.revision)).rejects.toThrow('changed')
    expect((await read()).explicit).toBe(true)
  }
)
