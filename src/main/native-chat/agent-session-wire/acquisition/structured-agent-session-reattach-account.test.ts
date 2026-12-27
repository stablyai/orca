import { codexRunAccount } from '../../../codex/structured/launch/codex-structured-launch-account'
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
import { launchedUnderOtherAccount } from '../recovery/structured-agent-session-child-launch-account'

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
    expect(
      await launchedUnderOtherAccount(child, async () => selected, undefined, undefined, true)
    ).toBe(false)
    expect(
      await launchedUnderOtherAccount(
        child,
        async () => selected,
        undefined,
        () => true,
        true
      )
    ).toBe(true)
    expect(await launchedUnderOtherAccount(child, async () => first, undefined)).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it.each(['match', 'wrong account', 'wrong home', 'kept'])(
  'checks a named Codex proof and releases rejected starts: %s',
  async (mode) => {
    const home = '/profiles/a'
    let running = false
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => {
          const acquired = await adapter.acquire(input)
          if (!input.targetAccount) {
            return acquired
          }
          running = true
          const checkNamed = async () => {}
          const launchAccount =
            mode === 'kept'
              ? { kind: 'kept' as const }
              : codexRunAccount({
                  codexHome: home,
                  checkNamed,
                  launchAccount: {
                    route: 'managed',
                    accountId: mode === 'wrong account' ? 'b' : 'a',
                    codexHome: mode === 'wrong home' ? '/profiles/b' : home
                  }
                })
          return { ...acquired, launchAccount, checkNamed }
        },
        releaseAcquisition: async (input) => {
          const released = await adapter.releaseAcquisition!(input)
          if (released) {
            running = false
          }
          return released
        }
      })
    })
    try {
      const { host, store } = rig
      const { sessions, lifetime } = host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      await host.serialize(SESSION, () =>
        lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      const fence = store.requireWritableRecord(SESSION).lease.runtimeFence
      const result = await host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence), {
        targetAccount: { accountId: 'a', current: () => true }
      })
      expect(result.ok).toBe(mode === 'match')
      expect(running).toBe(mode === 'match')
      const record = store.requireWritableRecord(SESSION)
      if (mode === 'match') {
        expect(record.launchedAccount).toMatchObject({
          route: 'managed',
          accountId: 'a',
          accountHome: { path: home }
        })
      } else {
        expect(record.lease.ownerProcess).toBeNull()
      }
    } finally {
      await rig.dispose()
    }
  }
)
