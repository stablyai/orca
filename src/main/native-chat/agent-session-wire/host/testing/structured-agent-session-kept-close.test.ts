import { structuredAgentSessionLaunchContinuationDeps } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import * as relays from '../../../../provider-relay/app-provider-relays'
import { forgetListedProviderRelayChat } from '../../../../provider-relay/provider-relay-launch-inventory'
import { afterEach, expect, it, vi } from 'vitest'
import * as attribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { daemon, INSTANCE, relay } from './provider-relay-kept-run.test-fixture'
import { HOST_TEST_SESSION as id } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  relays.installProviderRelayRoute(null)
  forgetListedProviderRelayChat(id)
})

async function setup(delay?: Promise<void>, restart = true) {
  const { readProcessStartTimeMs } =
    await import('../../../../runtime/agent-session/ownership/agent-session-process-identity-probe')
  const startedAtMs = await readProcessStartTimeMs(process.pid)
  const instance = INSTANCE + crypto.randomUUID()
  const spawned = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let starts = 0
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        starts++
        relays.setProviderRelayRunPlacement(id, {
          kind: 'relayed',
          relayId: restart ? 'r-1' : `r-${starts}`,
          daemon: { instance, pid: process.pid, startedAtMs: startedAtMs ?? 1 }
        })
        const acquired = await adapter.acquire(input)
        if (!restart && starts === 2) {
          await input.onSpawned?.(acquired.process)
          spawned.resolve()
          await release.promise
          throw new Error('aborted')
        }
        return acquired
      }
    })
  })
  await rig.host.setSessionTabVisibility(id, true)
  await rig.store.backfillBackgroundSessions(() => false)
  if (restart) {
    vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue(crypto.randomUUID())
    await rig.crashRestartHostFromDisk()
    expect(rig.store.replacedRuntime(id)).toBeDefined()
  }
  const { host, store } = rig
  const rows = [{ ...relay('r-1'), chatKey: id }]
  const answer: { closed?: boolean } = {}
  const state = {
    live: true,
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
          state.live = rows.length > 0
        }
        return state.answer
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
  return { rig, state, host, hide, close, launch, rows, spawned, release }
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
    state.unknown = true
    await close()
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
    await expect(close()).rejects.toThrow()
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

it.each(['starting', 'ended'])(
  'uses ordinary close for a run from this app (%s)',
  async (stage) => {
    const { rig, host, hide, close, state, spawned, release, rows } = await setup(undefined, false)
    try {
      await host.close(id, 'evict')
      if (stage === 'starting') {
        rows[0] = { ...rows[0], relayId: 'r-2', attached: true }
        const sent = rig.send('hello', undefined, {
          fence: rig.store.getRecord(id)!.lease.runtimeFence
        })
        void sent.result.catch(() => {})
        await spawned.promise
      } else {
        state.unknown = true
      }
      await hide()
      await close()
    } finally {
      release.resolve()
      await rig.dispose()
    }
  }
)

it.each(['attached', 'ended'])('rechecks an inherited run that has since %s', async (stage) => {
  const { rig, host, state, rows, hide, close } = await setup()
  try {
    await host.conversation(id)
    await hide()
    rows[0] = {
      ...rows[0],
      ...(stage === 'attached'
        ? { attached: true }
        : { exit: { code: 0, signal: null }, outputEnded: true })
    }
    state.answer = { closed: true }
    await (stage === 'attached' ? expect(close()).rejects.toThrow() : close())
    expect(rows).toHaveLength(1)
  } finally {
    await rig.dispose()
  }
})
