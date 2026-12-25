import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliChannelLag,
  type AgentCliUpdate
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { agentCliUpdateHostTarget } from './agent-cli-updates'
import { agentCliUpdateRows } from '@/components/status-bar/updates/AgentCliUpdateList'
import {
  agentCliUpdateRowsByKey,
  targetPhase
} from '@/components/agent-cli-update/agent-cli-update-card-run'
import {
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  agentCliUpdateOfferedRow
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'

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
  status: {
    ...createCompatibleRuntimeStatusResponse().result,
    capabilities: [...RUNTIME_CAPABILITIES]
  },
  checkedAt: 1
})

const listed = { updates: [stale], runs: {} }
// The slice keeps its check times per module, so fake clocks must march forward across describes.
let hour = 0

describe('checkAgentCliUpdatesOnOpen', () => {
  beforeEach(() => {
    callRuntimeRpc.mockReset()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + hour * 60 * 60_000)
    hour += 1
  })
  afterEach(() => vi.useRealTimers())

  it('keeps remote answers and checks when local consent is off', async () => {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'other' })])
    store.setState({
      settings: createGlobalSettingsFixture({ agentCliUpdateMode: 'off' }),
      runtimeStatusByEnvironmentId: new Map([['other', hostStatus()]]),
      agentCliUpdates: new Map([
        ['', listed],
        ['other', listed]
      ])
    })
    store.getState().clearAgentCliUpdates()
    expect([...store.getState().agentCliUpdates.keys()]).toEqual(['other'])
    callRuntimeRpc.mockResolvedValue({ updates: [{ ...stale, latestVersion: '3.0.0' }] })
    await store.getState().checkAgentCliUpdates(LOCAL)
    await store.getState().checkAgentCliUpdates(agentCliUpdateHostTarget('other'))
    expect(callRuntimeRpc).toHaveBeenCalledOnce()
    expect(store.getState().agentCliUpdates.get('other')?.updates[0]?.latestVersion).toBe('3.0.0')
  })

  it('only signals a fresh check for a successful scheduled request', async () => {
    const store = createTestStore()
    const fresh = vi.fn()
    callRuntimeRpc
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({ updates: [stale] })
    await store.getState().checkAgentCliUpdates(LOCAL, fresh)
    expect(fresh).not.toHaveBeenCalled()
    await store.getState().checkAgentCliUpdates(LOCAL, fresh)
    await store.getState().checkAgentCliUpdates(LOCAL, fresh)
    expect(fresh).toHaveBeenCalledTimes(1)
  })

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

  it('keeps a failed run past a newer release, which is offered without that failure', async () => {
    const store = createTestStore()
    const failure = { phase: 'failed', output: 'EACCES', latestVersion: '2.1.0' }
    const claudeRow = () => agentCliUpdateRows('', store.getState().agentCliUpdates.get('')!)[0]!
    const checkAfterOpenInterval = (latestVersion: string) => {
      vi.setSystemTime(Date.now() + 10_000)
      callRuntimeRpc.mockResolvedValueOnce({ updates: [{ ...stale, latestVersion }] })
      return store.getState().checkAgentCliUpdatesOnOpen(LOCAL)
    }
    await checkAfterOpenInterval('2.0.0')
    // The host read a release newer than this window's list as the update ran.
    callRuntimeRpc.mockResolvedValueOnce({ ok: false, output: 'EACCES', latestVersion: '2.1.0' })
    await store.getState().runAgentCliUpdate(LOCAL, 'claude')

    await checkAfterOpenInterval('2.1.0')
    const sameRelease = claudeRow()
    expect(sameRelease.run).toMatchObject(failure)
    expect(agentCliUpdateOfferedRow(sameRelease)).toBe(sameRelease)

    await checkAfterOpenInterval('2.10.0')
    const newerRelease = claudeRow()
    expect(newerRelease.run).toMatchObject(failure)
    expect(agentCliUpdateOfferedRow(newerRelease)).toEqual({ ...newerRelease, run: null })
    // A missing run reads as a landed update, so the toast would claim success.
    const target = { ...newerRelease, hostLabel: null, from: '1.0.0', to: '2.0.0' }
    expect(targetPhase(target, agentCliUpdateRowsByKey([newerRelease]))).toBe('failed')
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

  it('scopes picker-open refresh checks without throttling or wiping unrelated agents, and preserves channelLags across settleRun', async () => {
    const codexUpdate: AgentCliUpdate = { ...stale, agent: 'codex', command: 'codex update' }
    const claudeLag: AgentCliChannelLag = {
      agent: 'claude',
      installedVersion: '2.1.275',
      channelLatestVersion: '2.1.275',
      models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }],
      switchCommand: 'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
    }
    callRuntimeRpc
      .mockResolvedValueOnce({ updates: [stale], channelLags: [claudeLag] })
      .mockResolvedValueOnce({ updates: [codexUpdate] })
      .mockResolvedValueOnce({ updates: [codexUpdate] })
      .mockResolvedValueOnce({ ok: true })
    const store = createTestStore()
    await store.getState().checkAgentCliUpdates(LOCAL)
    vi.setSystemTime(Date.now() + 11_000)
    await store
      .getState()
      .checkAgentCliUpdatesOnOpen(LOCAL, { agents: ['codex'], refreshModelList: true })
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      LOCAL,
      'agentCliUpdate.check',
      { agents: ['codex'], refreshModelList: true },
      expect.anything()
    )
    expect(store.getState().agentCliUpdates.get('')).toEqual({
      updates: [stale, codexUpdate],
      channelLags: [claudeLag],
      runs: {}
    })
    const beforeMap = store.getState().agentCliUpdates
    vi.setSystemTime(Date.now() + 11_000)
    await store
      .getState()
      .checkAgentCliUpdatesOnOpen(LOCAL, { agents: ['codex'], refreshModelList: true })
    expect(store.getState().agentCliUpdates).toBe(beforeMap)
    expect(await store.getState().runAgentCliUpdate(LOCAL, 'codex')).toBe(true)
    expect(store.getState().agentCliUpdates.get('')).toEqual({
      updates: [stale],
      channelLags: [claudeLag],
      runs: {},
      updated: { codex: true }
    })
  })

  it('lets a full check inside the open interval answer a scoped picker check', async () => {
    let answer = (): void => {}
    callRuntimeRpc.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ updates: [stale] })
        })
    )
    const store = createTestStore()
    const scoped = { agents: ['claude'], refreshModelList: true } as const
    const full = store.getState().checkAgentCliUpdates(LOCAL)
    vi.setSystemTime(Date.now() + 1_000)
    let joined = false
    const open = store
      .getState()
      .checkAgentCliUpdatesOnOpen(LOCAL, scoped)
      .then(() => {
        joined = true
      })
    await Promise.resolve()
    expect(joined).toBe(false)
    answer()
    await Promise.all([full, open])
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, scoped)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

    // Past the open interval the picker asks for its own agent again.
    callRuntimeRpc.mockResolvedValue({ updates: [] })
    vi.setSystemTime(Date.now() + 10_000)
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, scoped)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      LOCAL,
      'agentCliUpdate.check',
      { agents: ['claude'], refreshModelList: true },
      expect.anything()
    )

    // A full check that failed answers for no one.
    callRuntimeRpc
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({ updates: [] })
    vi.setSystemTime(Date.now() + 11 * 60_000)
    await store.getState().checkAgentCliUpdates(LOCAL)
    await store.getState().checkAgentCliUpdatesOnOpen(LOCAL, scoped)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(4)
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

  it("drops a removed machine's relayed WSL host's late answer and run result", async () => {
    // The machine's own WSL host reaches this window only through it, so it went with it.
    const relayed = 'relayed-wsl:left:wsl%3AUbuntu'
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
      agentCliUpdates: new Map([['', listed]]),
      runtimeStatusByEnvironmentId: new Map([[relayed, hostStatus()]])
    })
    const late = store.getState().checkAgentCliUpdates(agentCliUpdateHostTarget(relayed))
    const run = store.getState().runAgentCliUpdate(agentCliUpdateHostTarget(relayed), 'claude')
    await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalledTimes(2))
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'kept' })])
    answers[0]({ updates: [stale] })
    answers[1]({ ok: false, output: 'failed' })
    await late
    await run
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

    await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)

    expect(await run).toBe(false)
    expect(store.getState().agentCliUpdates.get('')?.runs.claude?.phase).toBe('failed')
  })

  it('lets a host answer that comes after the deadline settle the row', async () => {
    vi.useFakeTimers()
    callRuntimeRpc.mockReset()
    let answer = (): void => {}
    callRuntimeRpc.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ ok: true })
      })
    )
    const store = createTestStore()
    store.setState({ agentCliUpdates: new Map([['', listed]]) })
    const run = store.getState().runAgentCliUpdate(LOCAL, 'claude')
    await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
    expect(await run).toBe(false)

    answer()
    await vi.waitFor(() =>
      expect(store.getState().agentCliUpdates.get('')).toEqual({
        updates: [],
        runs: {},
        updated: { claude: true }
      })
    )
  })

  it('runs three updates on a host at once and queues the rest', async () => {
    callRuntimeRpc.mockReset()
    const answers: (() => void)[] = []
    callRuntimeRpc.mockImplementation(
      () => new Promise((resolve) => answers.push(() => resolve({ ok: true })))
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

  it('filters atLatest by eligible agents so an older full check cannot clear a superseded agent failed run', async () => {
    callRuntimeRpc.mockReset()
    vi.useFakeTimers({ toFake: ['Date'] })
    let settleFull!: (value: unknown) => void
    callRuntimeRpc
      .mockImplementationOnce(() => new Promise((r) => (settleFull = r)))
      .mockResolvedValueOnce({ updates: [stale] })
    const target = agentCliUpdateHostTarget('race-host')
    const store = createTestStore()
    const failed = { phase: 'failed' as const, output: 'err', finishedAt: 1 }
    store.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'race-host' })])
    store.setState({
      runtimeStatusByEnvironmentId: new Map([['race-host', hostStatus()]]),
      agentCliUpdates: new Map([
        ['race-host', { updates: [stale], runs: { claude: failed, codex: failed } }]
      ])
    })
    const oldFull = store.getState().checkAgentCliUpdates(target)
    // Past the open interval, so the picker asks on its own while the full check is still out.
    vi.setSystemTime(Date.now() + 11_000)
    await store
      .getState()
      .checkAgentCliUpdatesOnOpen(target, { agents: ['claude'], refreshModelList: true })
    settleFull({ updates: [], current: ['claude', 'codex'] })
    await oldFull
    expect(store.getState().agentCliUpdates.get('race-host')?.runs).toEqual({ claude: failed })
  })
})
