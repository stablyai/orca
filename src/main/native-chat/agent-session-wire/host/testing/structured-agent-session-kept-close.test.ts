import { structuredAgentSessionLaunchContinuationDeps } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import * as relays from '../../../../provider-relay/app-provider-relays'
import {
  listProviderRelayInstance,
  forgetListedProviderRelayChat
} from '../../../../provider-relay/provider-relay-launch-inventory'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { daemon, INSTANCE, relay, relayed } from './provider-relay-kept-run.test-fixture'
import { HOST_TEST_SESSION as id } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  relays.installProviderRelayRoute(null)
  forgetListedProviderRelayChat(id)
})

async function setup(delay?: Promise<void>) {
  const { readProcessStartTimeMs } =
    await import('../../../../runtime/agent-session/ownership/agent-session-process-identity-probe')
  const startedAtMs = await readProcessStartTimeMs(process.pid)
  const instance = INSTANCE + crypto.randomUUID()
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        relays.setProviderRelayRunPlacement(id, {
          kind: 'relayed',
          relayId: 'r-1',
          daemon: { instance, pid: process.pid, startedAtMs: startedAtMs ?? 1 }
        })
        return adapter.acquire(input)
      }
    })
  })
  await rig.host.setSessionTabVisibility(id, true)
  await rig.store.backfillBackgroundSessions(() => false)
  await rig.restartHostProcess()
  const { host, store } = rig
  const row = { ...relay('r-1'), chatKey: id }
  const rows = [row]
  const answer: { closed?: boolean } = {}
  const state = {
    live: true,
    full: 0,
    unknown: false,
    answer,
    retain: false
  }
  const client = daemon(instance, () => [])
  Object.assign(client, {
    request: async (type: string, filter?: { relayId?: string; relayIds?: string[] }) => {
      if (type === 'relayClose') {
        if (state.answer.closed && !state.retain) {
          const index = rows.findIndex((r) => r.relayId === filter?.relayId)
          if (index !== -1) {
            rows.splice(index, 1)
          }
          state.live = rows.includes(row)
        }
        return state.answer
      }
      if (!filter) {
        state.full++
      }
      if (state.unknown) {
        throw new Error('offline')
      }
      return {
        listsChats: true,
        daemonInstance: instance,
        relays: rows.filter((r) => !filter?.relayIds || filter.relayIds.includes(r.relayId))
      }
    }
  })
  relays.registerReattachableProviderRelayAgent('codex-test', {
    provider: 'codex',
    opensEnded: true
  })
  relays.installProviderRelayRoute({
    current: async () => client,
    all: async () => {
      await delay
      return [client]
    },
    appVersion: 'test',
    idleStopMs: () => null
  })
  const hide = () => host.setSessionTabVisibility(id, false)
  const close = () => host.close(id, 'user-close')
  const launch = structuredAgentSessionLaunchContinuationDeps(host, () => false)!
  expect(store.getRecord(id)?.lastRunPlacement).toMatchObject({ relayId: 'r-1' })
  return { rig, state, host, hide, close, launch, rows, client, instance }
}

it('waits for the shared launch listing even when the daemon takes five seconds', async () => {
  const ready = Promise.withResolvers<void>()
  const { rig, state, hide, close } = await setup(ready.promise)
  try {
    await hide()
    state.answer = { closed: true }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const done = close().then(
      () => state.live,
      () => true
    )
    await vi.advanceTimersByTimeAsync(5000)
    ready.resolve()
    vi.useRealTimers()
    expect(await done).toBe(false)
  } finally {
    ready.resolve()
    await rig.dispose()
  }
})

it('refuses unknown, negative, missing and contradicted proof before a successful retry', async () => {
  const { rig, state, hide, close } = await setup()
  try {
    await hide()
    state.unknown = true
    await expect(close()).rejects.toThrow()
    state.unknown = false
    state.answer = { closed: false }
    await expect(close()).rejects.toThrow()
    state.answer = {}
    await expect(close()).rejects.toThrow()
    state.answer = { closed: true }
    state.retain = true
    await expect(close()).rejects.toThrow()
    state.retain = false
    await close()
    expect(state.live).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it('a thread list retry still ends a released run after close failed', async () => {
  const { rig, state, hide, close, host } = await setup()
  const { setStructuredAgentSessionHost } = await import('../structured-agent-session-registry')
  const { finishRetiredChatClose } =
    await import('../../../../runtime/rpc/methods/session-tabs/finish-retired-chat-close')
  const { OrcaRuntimeService } = await import('../../../../runtime/orca-runtime')
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
  vi.spyOn(runtime, 'chatTabPeople').mockReturnValue(['owner'])
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  setStructuredAgentSessionHost(host)
  try {
    await hide()
    await close().catch(() => {})
    expect(state.live).toBe(true)
    state.answer = { closed: true }
    await expect(
      finishRetiredChatClose(
        { runtime },
        {
          worktree: 'workspace-1',
          publicationEpoch: 'published',
          snapshotVersion: 2,
          activeGroupId: null,
          activeTabId: null,
          activeTabType: null,
          tabs: []
        },
        'agent-session:session-alpha',
        id
      )
    ).resolves.toMatchObject({ agentStopped: true })
    expect(state.live).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})

it.each(['open', 'claim'])('a late launch cannot %s a closed chat', async (stage) => {
  const { rig, state, host, hide, close, launch } = await setup()
  try {
    state.answer = { closed: true }
    if (stage === 'claim') {
      await host.conversation(id)
    }
    const { sessions } = host.collaboratorsForTests()
    const before = rig.starts.mock.calls.length
    const pending = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const serialize = host.serialize
    host.serialize = (key, step) => {
      host.serialize = serialize
      entered.resolve()
      return pending.promise.then(() => serialize(key, step))
    }
    const rebound = launch.rebindKeptAgent!(id)
    await entered.promise
    await hide()
    await close()
    pending.resolve()
    expect(await rebound).toBe('unresolved')
    expect(sessions.has(id)).toBe(false)
    expect(rig.starts.mock.calls.length).toBe(before)
    expect(await rig.restartOffers()).toEqual([])
  } finally {
    await rig.dispose()
  }
})

it('waits for an attached acquisition to unwind before confirming close', async () => {
  const { rig, state, host, launch, hide, close } = await setup()
  const release = rig.holdNextStart()
  try {
    state.answer = { closed: true }
    const rebound = launch.rebindKeptAgent!(id)
    await eventually(() => expect(rig.starts.mock.calls.length).toBe(2))
    await hide()
    let ended = false
    const done = close().then(() => {
      ended = true
    })
    await host.serialize(id, async () => {})
    const early = ended
    release()
    await done
    await rebound
    expect(early).toBe(false)
    expect(state.live).toBe(false)
  } finally {
    release()
    await rig.dispose()
  }
})

it('repairs a closed live run from the launch inventory without another full listing', async () => {
  const { rig, state, rows, client, instance } = await setup()
  try {
    const peers = ['bot-home', 'background', 'shared-chat', 'remote-chat', 'reopened', 'ended-chat']
    const records = peers.map((sessionId) => {
      rows.push({
        ...relay(sessionId, sessionId === 'ended-chat' ? { code: 0, signal: null } : null),
        chatKey: sessionId
      })
      return agentSessionRecordFixture({
        sessionId,
        provider: 'codex',
        location: {
          workspaceId: sessionId,
          executionHostId: sessionId === 'remote-chat' ? 'ssh:elsewhere' : 'local'
        },
        lastRunPlacement: {
          ...relayed(7, 42, instance),
          relayId: sessionId,
          ...(sessionId === 'shared-chat' ? { workload: 'shared-chat' } : {})
        }
      })
    })
    await seedTestAgentSessionRecordStore(rig.root, {
      records: [rig.store.getRecord(id)!, ...records],
      sessionTabs: []
    })
    await rig.crashRestartHostFromDisk()
    const { host, store } = rig
    host.deps.isBotHome = (workspace) => workspace === 'bot-home'
    await store.backfillBackgroundSessions((record) => record.sessionId === 'background')
    await host.setSessionTabVisibility('reopened', true)
    expect(store.listRecords()).toHaveLength(7)
    const launch = structuredAgentSessionLaunchContinuationDeps(host, () => false)!

    state.answer = { closed: true }
    await listProviderRelayInstance(client, instance)
    expect(await launch.keptRunning!()).toEqual(new Set(['background', 'reopened']))
    await vi.waitFor(() => expect(state.live).toBe(false))
    await Promise.all(peers.map((key) => host.serialize(key, async () => {})))
    expect(rows.map((r) => r.chatKey)).toEqual(peers)
    expect(state.full).toBe(1)
  } finally {
    await rig.dispose()
  }
})
