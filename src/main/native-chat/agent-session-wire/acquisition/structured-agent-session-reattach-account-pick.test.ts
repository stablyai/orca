import { expect, it, vi } from 'vitest'
import { setProviderRelayRunPlacement } from '../../../provider-relay/app-provider-relays'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

it('a send while a busy kept agent reattaches runs on the account picked before the restart', async () => {
  const old = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/old' }
  const picked = { variable: 'CLAUDE_CONFIG_DIR', path: '/profiles/picked' }
  const launches = [{ home: old }, { home: old, kept: true }, { home: picked }]
  let running: (typeof launches)[number] | undefined
  const sentOn: string[] = []
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    starting: true,
    hostDeps: { launchAccountHome: async () => picked },
    wrapAdapter: (adapter) => ({
      ...adapter,
      // The kept agent still runs the turn it had before the restart.
      holdsDispatch: () => running?.kept === true,
      acquire: async (input) => {
        running = launches.shift()
        setProviderRelayRunPlacement(SESSION, {
          kind: 'relayed',
          relayId: 'relay',
          daemon: { instance: 'daemon', pid: 500, startedAtMs: 1000 }
        })
        return {
          ...(await adapter.acquire(input)),
          launchAccount: running!.kept
            ? { kind: 'kept' as const }
            : { kind: 'fresh' as const, route: 'managed' as const, accountHome: running!.home }
        }
      },
      dispatch: async (input) => {
        sentOn.push(running!.home.path)
        return adapter.dispatch(input)
      }
    })
  })
  try {
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const phase = () => sessions.get(SESSION)?.child?.phase
    await rig.proveStart()
    await eventually(() => expect(phase()).toBe('ready'))
    await store.updateRecord(SESSION, {
      kind: 'claude-account',
      account: { kind: 'managed', accountId: 'picked' },
      now: 1
    })
    await host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(fence, {
          provider: 'claude',
          agent: 'claude',
          providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
        })
      )
    ).toMatchObject({
      ok: true
    })
    await eventually(() => expect(phase()).toBe('starting'))
    const firstPass = vi.spyOn(sessions.get(SESSION)!.journal.reads, 'outgrownChild')
    const { result } = rig.send('next', undefined, {
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    expect(await result).toMatchObject({ ok: true })
    // The delivery's first pass runs while the kept agent is still starting.
    await vi.waitFor(() => expect(firstPass).toHaveBeenCalled())
    await rig.proveStart()
    await eventually(() => {
      if (phase() === 'starting') {
        rig.proveOpen()
      }
      expect(sentOn).toHaveLength(1)
    })
    expect(sentOn).toEqual([picked.path])
    // The next pass finds the agent on the picked account and settles the pick.
    expect(launches).toHaveLength(0)
    await eventually(() => expect(store.getRecord(SESSION)!.claudeAccountRepick).toBeUndefined())
  } finally {
    await rig.dispose()
  }
})
