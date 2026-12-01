import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdate
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { agentCliUpdateHostTarget } from './agent-cli-updates'
import { agentCliUpdateHostCheckable } from './agent-cli-update-target'
import {
  agentCliUpdateStartable,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  agentCliUpdateRowsByKey,
  buildAgentCliUpdateToastItems,
  targetPhase,
  type RunTarget
} from '@/components/agent-cli-update/agent-cli-update-card-run'
import { agentCliUpdateRows } from '@/components/status-bar/updates/AgentCliUpdateList'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: () => new Promise(() => {})
}))

const LOCAL = { kind: 'local' } as const
const stale: AgentCliUpdate = {
  agent: 'claude',
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  command: 'claude update',
  runnable: true
}

const hostStatus = (): RuntimeEnvironmentStatus => ({
  status: createCompatibleRuntimeStatusResponse().result,
  checkedAt: 1
})

const listed = { updates: [stale], runs: {} }

describe('checkAgentCliUpdatesOnOpen', () => {
  let hour = 0
  beforeEach(() => {
    callRuntimeRpc.mockReset()
    vi.useFakeTimers({ toFake: ['Date'] })
    hour += 1
    vi.setSystemTime(Date.now() + hour * 60 * 60_000)
  })
  afterEach(() => vi.useRealTimers())

  it('asks again within the periodic interval, at most once in ten seconds', async () => {
    callRuntimeRpc.mockResolvedValueOnce({ updates: [stale] })
    const store = createTestStore()
    await store.getState().checkAgentCliUpdates(LOCAL)
    // The user updates Claude Code in a terminal; no finish event comes.
    callRuntimeRpc.mockResolvedValue({ updates: [] })
    vi.setSystemTime(Date.now() + 5_000)
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

    vi.setSystemTime(Date.now() + 5_000)
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      LOCAL,
      'agentCliUpdate.check',
      { agents: AGENT_CLI_UPDATE_AGENTS },
      expect.anything()
    )
    expect(store.getState().agentCliUpdates.get('')?.updates).toEqual([])
    // The periodic check still waits out its own interval after that.
    await store.getState().checkAgentCliUpdates(LOCAL)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('joins a check still on its way past the open interval instead of starting another', async () => {
    let answer = (): void => {}
    callRuntimeRpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ updates: [] })
        })
    )
    const store = createTestStore()
    const startup = store.getState().checkAgentCliUpdates(LOCAL)
    vi.setSystemTime(Date.now() + 15_000)
    let opened = false
    const open = store
      .getState()
      .checkAgentCliUpdatesOnOpen(LOCAL)
      .then(() => {
        opened = true
      })
    await Promise.resolve()
    expect(opened).toBe(false)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    answer()
    await Promise.all([startup, open])
    expect(opened).toBe(true)
  })
})

describe('forgetAgentCliUpdateHosts', () => {
  beforeEach(() => {
    callRuntimeRpc.mockReset()
  })

  it('drops removed hosts and their late answers and run results, keeping this computer and remaining hosts', async () => {
    const answers: ((value: unknown) => void)[] = []
    callRuntimeRpc.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const store = createTestStore()
    store
      .getState()
      .setRuntimeEnvironments([
        publicRuntimeEnvironment({ id: 'kept' }),
        publicRuntimeEnvironment({ id: 'left' })
      ])
    store.setState({
      agentCliUpdates: new Map([
        ['', listed],
        ['kept', listed]
      ]),
      runtimeStatusByEnvironmentId: new Map([
        ['kept', hostStatus()],
        ['left', hostStatus()]
      ])
    })
    const late = store.getState().checkAgentCliUpdates(agentCliUpdateHostTarget('left'))
    const run = store.getState().runAgentCliUpdate(agentCliUpdateHostTarget('left'), 'claude')
    await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(2))
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'kept' })])
    answers[0]({ updates: [stale] })
    answers[1]({ ok: false, output: 'failed' })
    await late
    await run
    expect([...store.getState().agentCliUpdates.keys()]).toEqual(['', 'kept'])

    store.getState().setRuntimeEnvironments([])
    expect([...store.getState().agentCliUpdates.keys()]).toEqual([''])
  })

  it('asks a re-paired peer afresh and drops the old peer answer that arrives late', async () => {
    const answers: (() => void)[] = []
    callRuntimeRpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          const updates = answers.length === 0 ? [stale] : []
          answers.push(() => resolve({ updates }))
        })
    )
    const store = createTestStore()
    const connected = new Map([['peer', hostStatus()]])
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer' })])
    store.setState({ runtimeStatusByEnvironmentId: connected })
    const old = store.getState().checkAgentCliUpdates(agentCliUpdateHostTarget('peer'))
    store
      .getState()
      .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer', pairingRevision: 2 })])
    store.setState({ runtimeStatusByEnvironmentId: connected })
    const fresh = store.getState().checkAgentCliUpdates(agentCliUpdateHostTarget('peer'))
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    answers[1]()
    await fresh
    answers[0]()
    await old
    expect(store.getState().agentCliUpdates.has('peer')).toBe(false)
  })
})

describe('runAgentCliUpdate', () => {
  afterEach(() => vi.useRealTimers())

  it('fails a run the host never answers, so the update is not left running', async () => {
    vi.useFakeTimers()
    callRuntimeRpc.mockReset()
    // Local calls carry no timeout of their own: an updater that never exits never answers.
    callRuntimeRpc.mockReturnValue(new Promise(() => {}))
    const store = createTestStore()
    store.setState({ agentCliUpdates: new Map([['', listed]]) })
    const run = store.getState().runAgentCliUpdate(LOCAL, 'claude')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getState().agentCliUpdates.get('')?.runs.claude?.phase).toBe('running')

    await vi.advanceTimersByTimeAsync(12 * 60_000)

    expect(await run).toBe(false)
    expect(store.getState().agentCliUpdates.get('')?.runs.claude?.phase).toBe('failed')
  })

  it('lets a host answer that comes after the deadline settle the row', async () => {
    vi.useFakeTimers()
    callRuntimeRpc.mockReset()
    let answer = (): void => {}
    callRuntimeRpc.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ ok: true, verifiedVersion: '2.0.0' })
      })
    )
    const store = createTestStore()
    store.setState({ agentCliUpdates: new Map([['', listed]]) })
    const run = store.getState().runAgentCliUpdate(LOCAL, 'claude')
    await vi.advanceTimersByTimeAsync(12 * 60_000)
    expect(await run).toBe(false)

    answer()
    await vi.waitFor(() =>
      expect(store.getState().agentCliUpdates.get('')).toMatchObject({
        updates: [],
        runs: { claude: { phase: 'verified' } },
        updated: { claude: true }
      })
    )
  })

  it('runs three updates on a host at once and queues the rest', async () => {
    callRuntimeRpc.mockReset()
    const answers: (() => void)[] = []
    callRuntimeRpc.mockImplementation(
      () =>
        new Promise((resolve) =>
          answers.push(() => resolve({ ok: true, verifiedVersion: '2.0.0' }))
        )
    )
    const store = createTestStore()
    const agents = ['claude', 'codex', 'grok', 'opencode'] as const
    store.setState({
      agentCliUpdates: new Map([
        ['', { updates: agents.map((agent) => ({ ...stale, agent })), runs: {} }]
      ])
    })
    const runs = agents.map((agent) => store.getState().runAgentCliUpdate(LOCAL, agent))
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    const phases = () =>
      agents.map((agent) => store.getState().agentCliUpdates.get('')?.runs[agent]?.phase)
    expect(phases()).toEqual(['running', 'running', 'running', 'queued'])

    answers[0]()
    await runs[0]
    await vi.waitFor(() => expect(phases()[3]).toBe('running'))
    answers.slice(1).forEach((answer) => answer())
    await vi.waitFor(() => expect(answers).toHaveLength(4))
    answers[3]()
    expect(await Promise.all(runs)).toEqual([true, true, true, true])
  })

  it('drops a failed run once a later check reads the CLI at its latest release', async () => {
    callRuntimeRpc.mockReset()
    callRuntimeRpc.mockResolvedValueOnce({ ok: false, output: 'still 1.0.0' })
    // A host no other test asked, so no earlier check time or answer in flight applies.
    const target = agentCliUpdateHostTarget('settled')
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'settled' })])
    store.setState({
      agentCliUpdates: new Map([['settled', listed]]),
      runtimeStatusByEnvironmentId: new Map([['settled', hostStatus()]])
    })
    await store.getState().runAgentCliUpdate(target, 'claude')
    expect(store.getState().agentCliUpdates.get('settled')?.runs.claude?.phase).toBe('failed')

    // The user fixed the CLI in a terminal; the host now reads it at its latest release.
    callRuntimeRpc.mockResolvedValueOnce({ updates: [], current: ['claude'] })
    await store.getState().checkAgentCliUpdates(target)

    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(store.getState().agentCliUpdates.get('settled')).toEqual({ updates: [], runs: {} })
  })

  it('does not dispatch a queued installer to a replacement peer under the same ID', async () => {
    callRuntimeRpc.mockReset()
    const replies: (() => void)[] = []
    callRuntimeRpc.mockImplementation(
      () =>
        new Promise((resolve) =>
          replies.push(() => resolve({ ok: true, verifiedVersion: '2.0.0' }))
        )
    )
    const store = createTestStore()
    const agents = ['claude', 'codex', 'copilot', 'opencode'] as const
    const target = agentCliUpdateHostTarget('peer')
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer' })])
    store.setState({
      runtimeStatusByEnvironmentId: new Map([['peer', hostStatus()]]),
      agentCliUpdates: new Map([
        ['peer', { updates: agents.map((agent) => ({ ...stale, agent })), runs: {} }]
      ])
    })
    const runs = agents.map((agent) => store.getState().runAgentCliUpdate(target, agent))
    await vi.waitFor(() => expect(replies).toHaveLength(3))
    expect(store.getState().agentCliUpdates.get('peer')?.runs.opencode?.phase).toBe('queued')

    store
      .getState()
      .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'peer', pairingRevision: 2 })])
    store.setState({ runtimeStatusByEnvironmentId: new Map([['peer', hostStatus()]]) })
    replies.forEach((reply) => reply())
    expect(await Promise.all(runs)).toEqual([false, false, false, false])
    expect(replies).toHaveLength(3)
    expect(store.getState().agentCliUpdates.has('peer')).toBe(false)
  })
})

describe('reconciling update results', () => {
  beforeEach(() => callRuntimeRpc.mockReset())

  it('clears a legacy completion on refresh without reporting verified success', async () => {
    const store = createTestStore()
    const target = agentCliUpdateHostTarget('legacy')
    const old = hostStatus()
    old.status!.capabilities = ['agent-cli-update.v1']
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'legacy' })])
    store.setState({
      agentCliUpdates: new Map([['legacy', listed]]),
      runtimeStatusByEnvironmentId: new Map([['legacy', old]])
    })
    callRuntimeRpc.mockImplementation(async (_target, method, _params, options) => {
      options?.beforeSend?.()
      return method === 'agentCliUpdate.run' ? { ok: true } : { updates: [] }
    })
    const onVerified = vi.fn()
    if (await store.getState().runAgentCliUpdate(target, 'claude')) {
      onVerified()
    }
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)
    expect(store.getState().agentCliUpdates.get('legacy')).toMatchObject({
      updates: [],
      runs: { claude: { phase: 'legacy-complete' } }
    })
    expect(onVerified).not.toHaveBeenCalled()
  })

  it('supersedes a passive check with a wake-capable verification on the same peer', async () => {
    const store = createTestStore()
    const target = agentCliUpdateHostTarget('checking')
    const status = createCompatibleRuntimeStatusResponse().result
    status.capabilities = ['agent-cli-update.v1', 'agent-cli-update.verified.v1']
    store
      .getState()
      .setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'checking', pairingRevision: 1 })])
    store.setState({
      runtimeStatusByEnvironmentId: new Map([['checking', { checkedAt: 1, status }]])
    })
    const earlier = Promise.withResolvers<unknown>()
    callRuntimeRpc.mockReturnValueOnce(earlier.promise)
    const passive = store.getState().checkAgentCliUpdatesOnOpen(target)
    expect(callRuntimeRpc.mock.calls[0][3]).toMatchObject({ wake: false })
    const failure = {
      phase: 'failed',
      attempt: 1,
      output: '',
      unknown: true,
      targetVersion: '2.0.0',
      finishedAt: 1
    } as const
    store.setState({
      agentCliUpdates: new Map([['checking', { updates: [stale], runs: { claude: failure } }]]),
      runtimeStatusByEnvironmentId: new Map([
        [
          'checking',
          {
            status: null,
            checkedAt: 1,
            snapshot: {
              status,
              environmentId: 'checking',
              pairingRevision: 1,
              sequence: 1,
              checkedAt: 1,
              verification: 'unavailable',
              transport: 'disconnected'
            }
          }
        ]
      ])
    })
    await store.getState().checkAgentCliUpdatesOnOpen(target)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    callRuntimeRpc.mockResolvedValueOnce({
      updates: [stale],
      verifiedVersions: { claude: '2.0.0' }
    })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      target,
      'agentCliUpdate.check',
      { agents: AGENT_CLI_UPDATE_AGENTS, verify: ['claude'] },
      expect.objectContaining({ wake: true, expectedEnvironmentPairingRevision: 1 })
    )
    earlier.resolve({ updates: [stale] })
    await passive
    expect(store.getState().agentCliUpdates.get('checking')).toMatchObject({
      updates: [],
      runs: { claude: { phase: 'verified', version: '2.0.0' } }
    })
    const newer = { ...stale, installedVersion: '2.0.0', latestVersion: '3.0.0' }
    callRuntimeRpc.mockResolvedValueOnce({ updates: [newer] })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)
    expect(store.getState().agentCliUpdates.get('checking')?.updates).toEqual([newer])
  })

  it('keeps Manual available on pre-send refusal and treats a lost sent reply as unknown', async () => {
    const store = createTestStore()
    const sent = vi.fn()
    store.setState({ agentCliUpdates: new Map([['', listed]]) })
    const manual = { ...stale, runnable: false }
    callRuntimeRpc.mockImplementationOnce(async (_target, _method, _params, options) => {
      const host = store.getState().agentCliUpdates.get('')!
      store.setState({ agentCliUpdates: new Map([['', { ...host, updates: [manual] }]]) })
      options.beforeSend()
      sent()
    })
    expect(await store.getState().runAgentCliUpdate(LOCAL, 'claude')).toBe(false)
    expect(sent).not.toHaveBeenCalled()
    expect(store.getState().agentCliUpdates.get('')).toMatchObject({
      updates: [manual],
      runs: { claude: { phase: 'failed' } }
    })
    expect(store.getState().agentCliUpdates.get('')?.runs.claude).not.toHaveProperty('unknown')
    store.setState({ agentCliUpdates: new Map([['', listed]]) })
    callRuntimeRpc.mockImplementationOnce(async (_target, _method, _params, options) => {
      options.beforeSend()
      sent()
      throw new Error('response lost')
    })
    expect(await store.getState().runAgentCliUpdate(LOCAL, 'claude')).toBe(false)
    expect(sent).toHaveBeenCalledOnce()
    expect(store.getState().agentCliUpdates.get('')?.runs.claude).toMatchObject({
      phase: 'failed',
      unknown: true
    })
  })

  const legacyPeer = (id: string) => {
    const store = createTestStore()
    const status = hostStatus()
    status.status!.capabilities = ['agent-cli-update.v1']
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id })])
    store.setState({
      agentCliUpdates: new Map([[id, listed]]),
      runtimeStatusByEnvironmentId: new Map([[id, status]])
    })
    return store
  }
  const loseReply = async (store: ReturnType<typeof createTestStore>, id: string) => {
    callRuntimeRpc.mockImplementationOnce(async (_target, _method, _params, options) => {
      options.beforeSend()
      throw new Error('response lost')
    })
    expect(await store.getState().runAgentCliUpdate(agentCliUpdateHostTarget(id), 'claude')).toBe(
      false
    )
    expect(store.getState().agentCliUpdates.get(id)?.runs.claude).toMatchObject({
      phase: 'failed',
      unknown: true
    })
  }
  const runs = () =>
    callRuntimeRpc.mock.calls.filter(([, method]) => method === 'agentCliUpdate.run').length

  it("opens Retry from a v1 host's lost reply once a Check still finds the offer", async () => {
    const store = legacyPeer('lost-offered')
    const target = agentCliUpdateHostTarget('lost-offered')
    await loseReply(store, 'lost-offered')
    // A passive check alone leaves the uncertainty in place.
    callRuntimeRpc.mockResolvedValueOnce({ updates: [stale] })
    await store.getState().checkAgentCliUpdatesOnOpen(target)
    expect(store.getState().agentCliUpdates.get('lost-offered')?.runs.claude).toMatchObject({
      unknown: true
    })

    callRuntimeRpc.mockResolvedValueOnce({ updates: [stale] })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)

    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      target,
      'agentCliUpdate.check',
      { agents: AGENT_CLI_UPDATE_AGENTS },
      expect.anything()
    )
    const host = store.getState().agentCliUpdates.get('lost-offered')!
    expect(host.runs.claude).toMatchObject({ phase: 'failed', targetVersion: '2.0.0' })
    expect(host.runs.claude).not.toHaveProperty('unknown')
    expect(host.runs.claude).toMatchObject({
      output: expect.stringContaining('may not have finished')
    })
    expect(
      agentCliUpdateStartable({ agent: 'claude', update: stale, run: host.runs.claude ?? null })
    ).toBe(true)
    expect(runs()).toBe(1)
  })

  it("keeps a v1 host's lost reply unconfirmed when a Check finds no offer", async () => {
    const store = legacyPeer('lost-absent')
    const target = agentCliUpdateHostTarget('lost-absent')
    await loseReply(store, 'lost-absent')
    const onVerified = vi.fn()
    callRuntimeRpc.mockResolvedValueOnce({ updates: [] })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)

    const host = store.getState().agentCliUpdates.get('lost-absent')!
    expect(host.updates).toEqual([])
    expect(host.runs.claude).toMatchObject({
      phase: 'failed',
      unknown: true,
      output: expect.stringContaining('does not confirm it finished')
    })
    if (host.runs.claude?.phase === 'verified') {
      onVerified()
    }
    expect(onVerified).not.toHaveBeenCalled()
    expect(runs()).toBe(1)
  })

  it("keeps a v1 host's lost reply unconfirmed when a check reads the CLI current", async () => {
    const store = legacyPeer('lost-current')
    const target = agentCliUpdateHostTarget('lost-current')
    await loseReply(store, 'lost-current')
    const blocked = {
      phase: 'failed',
      attempt: 9,
      blocked: true,
      output: '',
      finishedAt: 1
    } as const
    store.setState({
      agentCliUpdates: new Map([
        [
          'lost-current',
          {
            ...store.getState().agentCliUpdates.get('lost-current')!,
            runs: {
              ...store.getState().agentCliUpdates.get('lost-current')!.runs,
              codex: blocked
            }
          }
        ]
      ])
    })
    // Passive, then the user's Check: a version read does not prove the updater stopped.
    callRuntimeRpc.mockResolvedValueOnce({ updates: [], current: ['claude', 'codex'] })
    await store.getState().checkAgentCliUpdatesOnOpen(target)
    callRuntimeRpc.mockResolvedValueOnce({ updates: [], current: ['claude', 'codex'] })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)

    const host = store.getState().agentCliUpdates.get('lost-current')!
    expect(host.runs.claude).toMatchObject({
      phase: 'failed',
      unknown: true,
      output: expect.stringContaining('does not confirm this update finished')
    })
    expect(host.updated).toBeUndefined()
    // The updater behind a blocked run may still be running, so its restart guidance stays.
    expect(host.runs.codex).toBe(blocked)
    expect(runs()).toBe(1)
  })

  it('refuses Check on a contact-revoked peer and keeps it for an offline one', async () => {
    const store = legacyPeer('revoked')
    const target = agentCliUpdateHostTarget('revoked')
    const status = createCompatibleRuntimeStatusResponse().result
    status.capabilities = ['agent-cli-update.v1']
    const snapshot = (verification: 'blocked' | 'unavailable') => ({
      status: null,
      checkedAt: 1,
      snapshot: {
        status,
        environmentId: 'revoked',
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1,
        verification,
        transport: 'disconnected' as const
      }
    })
    store.setState({ runtimeStatusByEnvironmentId: new Map([['revoked', snapshot('blocked')]]) })
    expect(agentCliUpdateHostCheckable(store.getState(), 'revoked')).toBe(false)
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    store.setState({
      runtimeStatusByEnvironmentId: new Map([['revoked', snapshot('unavailable')]])
    })
    expect(agentCliUpdateHostCheckable(store.getState(), 'revoked')).toBe(true)
    callRuntimeRpc.mockResolvedValueOnce({ updates: [] })
    await store.getState().checkAgentCliUpdatesOnOpen(target, true)
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      target,
      'agentCliUpdate.check',
      expect.anything(),
      expect.objectContaining({ wake: true })
    )
  })

  const lostAt = (attempt: number): AgentCliUpdateRun => ({
    phase: 'failed',
    attempt,
    unknown: true,
    targetVersion: '2.0.0',
    output: '',
    finishedAt: 1
  })
  const cardTarget = (hostKey: string, attempt: number | undefined): RunTarget => ({
    hostKey,
    hostLabel: null,
    agent: 'claude',
    from: '1.0.0',
    to: '2.0.0',
    attempt,
    registration: hostKey ? getRuntimeEnvironmentRegistration(hostKey) : undefined
  })

  it('settles a verified Check whose answer also reads the CLI current', async () => {
    const store = createTestStore()
    const blocked: AgentCliUpdateRun = {
      phase: 'failed',
      attempt: 3,
      blocked: true,
      targetVersion: '2.0.0',
      output: '',
      finishedAt: 1
    }
    const newer: AgentCliUpdate = {
      ...stale,
      agent: 'codex',
      installedVersion: '2.0.0',
      latestVersion: '3.0.0'
    }
    store.setState({
      agentCliUpdates: new Map([
        [
          '',
          {
            updates: [stale, { ...stale, agent: 'codex' }],
            runs: { claude: lostAt(1), codex: lostAt(2), opencode: blocked }
          }
        ]
      ])
    })
    // The host's own answer: each verified CLI is also at its latest release, or past this target.
    callRuntimeRpc.mockResolvedValueOnce({
      updates: [newer],
      current: ['claude', 'opencode'],
      verifiedVersions: { claude: '2.0.0', codex: '2.0.0' }
    })
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, true)

    const host = store.getState().agentCliUpdates.get('')
    expect(host?.runs).toEqual({
      claude: { phase: 'verified', attempt: 1, version: '2.0.0' },
      codex: { phase: 'verified', attempt: 2, version: '2.0.0' },
      opencode: blocked
    })
    // The completed offer goes; the newer release stays offered.
    expect(host?.updates).toEqual([newer])
    expect(targetPhase(cardTarget('', 1), store.getState().agentCliUpdates, () => true)).toBe(
      'done'
    )
  })

  it('keeps a lost blocked reply open when the CLI already reads at its target', async () => {
    const store = createTestStore()
    store.setState({
      agentCliUpdates: new Map([['', { updates: [], runs: { claude: lostAt(1) } }]])
    })
    // The host withholds the version of an install whose updater may still run; `current` alone
    // does not confirm its cleanup.
    callRuntimeRpc.mockResolvedValueOnce({ updates: [], current: ['claude'] })
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, true)

    const run = store.getState().agentCliUpdates.get('')?.runs.claude
    expect(run).toEqual(lostAt(1))
    expect(agentCliUpdateStartable({ agent: 'claude', update: stale, run: run ?? null })).toBe(
      false
    )
    expect(callRuntimeRpc.mock.calls.some(([, method]) => method === 'agentCliUpdate.run')).toBe(
      false
    )

    // Confirmed cleanup: the host verifies the version again, which settles the attempt.
    callRuntimeRpc.mockResolvedValueOnce({
      updates: [],
      current: ['claude'],
      verifiedVersions: { claude: '2.0.0' }
    })
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, true)
    expect(store.getState().agentCliUpdates.get('')?.runs.claude).toEqual({
      phase: 'verified',
      attempt: 1,
      version: '2.0.0'
    })
  })

  it("reads a v1 host's lost reply afresh instead of joining a Check sent before it", async () => {
    const store = legacyPeer('held')
    const target = agentCliUpdateHostTarget('held')
    const held = Promise.withResolvers<unknown>()
    callRuntimeRpc.mockReturnValueOnce(held.promise)
    const first = store.getState().checkAgentCliUpdatesOnOpen(target, true)
    await loseReply(store, 'held')
    callRuntimeRpc.mockResolvedValue({ updates: [stale] })

    const second = store.getState().checkAgentCliUpdatesOnOpen(target, true)
    await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(3))
    await second
    // The earlier answer predates the lost reply; it must not overwrite the newer read.
    held.resolve({ updates: [] })
    await first

    const host = store.getState().agentCliUpdates.get('held')
    expect(host?.updates).toEqual([stale])
    expect(host?.runs.claude).toMatchObject({ phase: 'failed', targetVersion: '2.0.0' })
    expect(host?.runs.claude).not.toHaveProperty('unknown')
    expect(runs()).toBe(1)
  })

  const newerRunnable: AgentCliUpdate = {
    ...stale,
    installedVersion: '2.0.0',
    latestVersion: '3.0.0'
  }
  const newerManual: AgentCliUpdate = { ...newerRunnable, command: 'npm i -g x', runnable: false }
  it.each([
    { name: 'still behind', offer: stale, unknown: false, retry: true },
    { name: 'a newer runnable release', offer: newerRunnable, unknown: true, retry: false },
    { name: 'a newer Manual release', offer: newerManual, unknown: true, retry: false },
    { name: 'a missing install', offer: undefined, unknown: true, retry: false },
    {
      name: 'an unreadable install',
      offer: { ...stale, installedVersion: 'unreadable' },
      unknown: true,
      retry: false
    }
  ])("presents a v1 host's lost reply truthfully for $name", async ({ offer, unknown, retry }) => {
    const id = 'lost-legacy'
    const store = legacyPeer(id)
    await loseReply(store, id)
    callRuntimeRpc.mockResolvedValueOnce({ updates: offer ? [offer] : [] })
    await store.getState().checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(id), true)

    const host = store.getState().agentCliUpdates.get(id)
    const run = host?.runs.claude
    expect(run?.phase).toBe('failed')
    expect(run?.phase === 'failed' && run.unknown === true).toBe(unknown)
    expect(
      agentCliUpdateStartable({ agent: 'claude', update: offer ?? null, run: run ?? null })
    ).toBe(retry)
    // The card shows Copy for a Manual release however the earlier attempt ended.
    const rows = host ? agentCliUpdateRows(id, host) : []
    const target = cardTarget(id, run?.attempt)
    const phase = targetPhase(target, store.getState().agentCliUpdates, () => true)
    const [item] = buildAgentCliUpdateToastItems(
      [],
      [target],
      [phase],
      agentCliUpdateRowsByKey(rows),
      new Map(),
      () => () => {}
    )
    expect(item?.manualCommand ?? null).toBe(offer?.runnable === false ? offer.command : null)
    expect(runs()).toBe(1)
  })
})
