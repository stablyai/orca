import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { AgentCliUpdate } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import {
  agentCliUpdateHostFlagsKey,
  agentCliUpdateHostTarget,
  parseAgentCliUpdateHostFlags
} from './agent-cli-updates'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: () => new Promise(() => {})
}))

const LOCAL = { kind: 'local' } as const
const offerFor = (agent: AgentCliUpdate['agent']): AgentCliUpdate => ({
  agent,
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  command: `${agent} update`,
  runnable: true
})
const lost: AgentCliUpdateRun = {
  phase: 'failed',
  attempt: 1,
  unknown: true,
  targetVersion: '2.0.0',
  output: '',
  finishedAt: 1
}

type Store = ReturnType<typeof createTestStore>
const setChecks = (store: Store, on: boolean): void =>
  store.setState({ settings: { ...getDefaultSettings('/fixture-home'), checkAgentCliUpdates: on } })
// The settings toggle's own sequence: clear, then save the setting.
const turnChecksOff = (store: Store): void => {
  store.getState().clearAgentCliUpdates()
  setChecks(store, false)
}
const methods = (): string[] => callRuntimeRpc.mock.calls.map(([, method]) => method)
const sends = (method: string): number => methods().filter((name) => name === method).length

/** Each RPC waits for its answer; `beforeSend` runs first, as the real transport does. */
function holdCalls() {
  const pending: {
    method: string
    sent: boolean
    resolve: (value: unknown) => void
    reject: (error: Error) => void
  }[] = []
  callRuntimeRpc.mockImplementation(
    (_target, method: string, _params, options?: { beforeSend?: () => void }) =>
      new Promise((resolve, reject) => {
        const call = { method, sent: false, resolve, reject }
        pending.push(call)
        try {
          options?.beforeSend?.()
          call.sent = true
        } catch (error) {
          reject(error)
        }
      })
  )
  return pending
}

beforeEach(() => {
  callRuntimeRpc.mockReset()
})
afterEach(() => vi.restoreAllMocks())

describe('turning CLI update checks off', () => {
  it('keeps started attempts and settles their late replies', async () => {
    const store = createTestStore()
    setChecks(store, true)
    const agents = ['claude', 'codex', 'opencode', 'grok'] as const
    store.setState({
      agentCliUpdates: new Map([['', { updates: agents.map(offerFor), runs: {} }]])
    })
    const calls = holdCalls()
    const runs = agents.map((agent) => store.getState().runAgentCliUpdate(LOCAL, agent))
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    expect(store.getState().agentCliUpdates.get('')?.runs.grok?.phase).toBe('queued')

    turnChecksOff(store)
    const host = store.getState().agentCliUpdates.get('')
    expect(host?.updates).toEqual([])
    expect(host?.runs.claude?.phase).toBe('running')
    // This computer stays listed, so an open card does not call it offline.
    expect(
      parseAgentCliUpdateHostFlags(agentCliUpdateHostFlagsKey(store.getState())).get('')?.online
    ).toBe(true)

    calls[0].resolve({ ok: true, verifiedVersion: '2.0.0' })
    calls[1].resolve({ ok: false, blocked: true, output: 'still running' })
    calls[2].reject(new Error('response lost'))
    await Promise.all(runs)

    const settled = store.getState().agentCliUpdates.get('')?.runs
    expect(settled?.claude).toMatchObject({ phase: 'verified', version: '2.0.0' })
    expect(settled?.codex).toMatchObject({ phase: 'failed', blocked: true })
    expect(settled?.opencode).toMatchObject({ phase: 'failed', unknown: true })
    // The queued update was never sent after the opt-out.
    expect(calls[3]?.sent ?? false).toBe(false)
    expect(settled?.grok).toMatchObject({ phase: 'failed' })
    expect(settled?.grok).not.toHaveProperty('unknown')
  })

  it('drops a passive answer still on its way instead of listing its offers', async () => {
    const store = createTestStore()
    setChecks(store, true)
    const calls = holdCalls()
    const check = store.getState().checkAgentCliUpdates(LOCAL)
    turnChecksOff(store)
    calls[0].resolve({ updates: [offerFor('claude')], current: [] })
    await check

    expect(store.getState().agentCliUpdates.get('')?.updates ?? []).toEqual([])
  })

  it.each([
    { name: 'this computer', id: null, verifies: true },
    { name: 'a host that cannot verify', id: 'legacy', verifies: false }
  ])('keeps a lost reply on $name unconfirmed across off and on', async ({ id, verifies }) => {
    const store = createTestStore()
    const target = id ? agentCliUpdateHostTarget(id) : LOCAL
    const key = id ?? ''
    if (id) {
      const status: RuntimeEnvironmentStatus = {
        status: createCompatibleRuntimeStatusResponse().result,
        checkedAt: 1
      }
      status.status!.capabilities = ['agent-cli-update.v1']
      store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id })])
      store.setState({ runtimeStatusByEnvironmentId: new Map([[id, status]]) })
    }
    store.setState({
      agentCliUpdates: new Map([[key, { updates: [offerFor('claude')], runs: { claude: lost } }]])
    })
    turnChecksOff(store)
    expect(store.getState().agentCliUpdates.get(key)?.runs.claude).toBe(lost)

    setChecks(store, true)
    callRuntimeRpc.mockResolvedValue({
      updates: [offerFor('claude')],
      current: [],
      ...(verifies ? { verifiedVersions: {} } : {})
    })
    await store.getState().checkAgentCliUpdates(target)

    expect(store.getState().agentCliUpdates.get(key)?.runs.claude).toMatchObject({
      phase: 'failed',
      unknown: true
    })
    expect(sends('agentCliUpdate.run')).toBe(0)
  })
})

describe('CLI update checks off here or on the host', () => {
  const peer = 'peer'
  const setup = (clientOn: boolean) => {
    const store = createTestStore()
    setChecks(store, clientOn)
    const status = createCompatibleRuntimeStatusResponse().result
    status.capabilities = ['agent-cli-update.v1', 'agent-cli-update.verified.v1']
    store
      .getState()
      .setRuntimeEnvironments([publicRuntimeEnvironment({ id: peer, pairingRevision: 1 })])
    store.setState({
      runtimeStatusByEnvironmentId: new Map([[peer, { status, checkedAt: 1 }]]),
      agentCliUpdates: new Map([[peer, { updates: [offerFor('claude')], runs: { claude: lost } }]])
    })
    return store
  }

  it.each([
    { clientOn: false, hostOn: false, explicit: false },
    { clientOn: false, hostOn: false, explicit: true },
    { clientOn: false, hostOn: true, explicit: false },
    { clientOn: false, hostOn: true, explicit: true },
    { clientOn: true, hostOn: false, explicit: false },
    { clientOn: true, hostOn: false, explicit: true },
    { clientOn: true, hostOn: true, explicit: false },
    { clientOn: true, hostOn: true, explicit: true }
  ])(
    'client $clientOn, host $hostOn, explicit $explicit',
    async ({ clientOn, hostOn, explicit }) => {
      const store = setup(clientOn)
      const info = vi.spyOn(toast, 'info')
      callRuntimeRpc.mockResolvedValue(
        hostOn
          ? { updates: [], current: ['claude'], verifiedVersions: { claude: '2.0.0' } }
          : { updates: [], current: [], disabled: true }
      )

      await store.getState().checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(peer), explicit)

      const host = store.getState().agentCliUpdates.get(peer)
      if (!clientOn) {
        // Nothing is asked, so the host is not woken; a Check says why instead of doing nothing.
        expect(callRuntimeRpc).not.toHaveBeenCalled()
        expect(host?.runs.claude).toBe(lost)
        expect(info.mock.calls.map(([message]) => message)).toEqual(
          explicit ? ['CLI update checks are off in Settings.'] : []
        )
        return
      }
      expect(callRuntimeRpc.mock.calls[0]?.[3]).toMatchObject({ wake: explicit })
      if (!hostOn) {
        // The host's opt-out holds even for a verification: its offers go, the attempt stays.
        expect(host?.updates).toEqual([])
        expect(host?.runs.claude).toBe(lost)
        expect(info.mock.calls.map(([message]) => message)).toEqual(
          explicit ? ['CLI update checks are off on that host.'] : []
        )
        return
      }
      // Both on: the host verifies the attempt, passive or not.
      expect(info).not.toHaveBeenCalled()
      expect(host?.runs.claude).toEqual({ phase: 'verified', attempt: 1, version: '2.0.0' })
    }
  )
})
