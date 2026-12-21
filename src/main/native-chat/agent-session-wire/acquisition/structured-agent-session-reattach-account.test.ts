import { expect, it } from 'vitest'
import { setProviderRelayRunPlacement } from '../../../provider-relay/app-provider-relays'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { launchedUnderOtherAccount } from '../recovery/structured-agent-session-outgrown-child'

it.each([true, false])('opens a kept child with only its proved home (known=%s)', async (known) => {
  const first = { variable: 'CODEX_HOME', path: '/profiles/a' }
  const selected = { variable: 'CODEX_HOME', path: '/profiles/b' }
  let kept = false
  const opened: unknown[] = []
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(SESSION, {
          kind: 'relayed',
          relayId: 'relay',
          daemon: { instance: 'daemon', pid: 500, startedAtMs: 1000 }
        })
        return {
          ...(await adapter.acquire(input)),
          ...(kept
            ? {
                launchAccount: { kind: 'kept' as const },
                accountHome: selected,
                accountKey: 'b'
              }
            : known
              ? {
                  launchAccount: {
                    kind: 'fresh' as const,
                    route: 'system' as const,
                    accountHome: first
                  },
                  accountHome: first
                }
              : {})
        }
      },
      open: (input) => {
        opened.push(input.accountHome)
        return adapter.open(input)
      }
    })
  })
  try {
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const ready = () => eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    await ready()
    await host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    kept = true
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    expect(await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence))).toMatchObject({
      ok: true
    })
    await ready()
    const child = sessions.get(SESSION)!.child!
    expect(child.accountKey).toBeUndefined()
    expect(child.accountHome).toEqual(known ? first : undefined)
    expect(opened.at(-1)).toEqual(known ? first : undefined)
    expect(await launchedUnderOtherAccount(child, async () => selected, undefined)).toBe(known)
    expect(await launchedUnderOtherAccount(child, async () => first, undefined)).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it('preserves a kept child launch note account key on normal reattach so account switches retire it', async () => {
  let kept = false
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(SESSION, {
          kind: 'relayed',
          relayId: 'relay',
          daemon: { instance: 'daemon', pid: 500, startedAtMs: 1000 }
        })
        return {
          ...(await adapter.acquire(input)),
          ...(kept
            ? {
                launchAccount: { kind: 'kept' as const, keptAccountKey: 'acct-a' },
                accountKey: 'acct-a'
              }
            : {
                launchAccount: {
                  kind: 'fresh' as const,
                  route: 'managed' as const,
                  accountId: 'acct-a'
                },
                accountKey: 'acct-a'
              })
        }
      }
    })
  })
  try {
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const ready = () => eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    await ready()
    await host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    kept = true
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    expect(await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence))).toMatchObject({
      ok: true
    })
    await ready()
    const child = sessions.get(SESSION)!.child!
    expect(child.accountKey).toBe('acct-a')
    expect(await launchedUnderOtherAccount(child, undefined, () => 'acct-b')).toBe(true)
    expect(await launchedUnderOtherAccount(child, undefined, () => 'acct-a')).toBe(false)
  } finally {
    await rig.dispose()
  }
})
