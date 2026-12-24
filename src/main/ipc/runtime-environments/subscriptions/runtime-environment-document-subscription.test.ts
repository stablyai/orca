import { expect, it, vi } from 'vitest'
import { subscribeRuntimeEnvironmentForDocument } from './runtime-environment-document-subscription'
import type { subscribeRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import {
  closeStreamsLeftBehind,
  closeSubscriptions
} from './runtime-environment-subscription-close'
import type { PendingRuntimeSubscription } from './runtime-environment-subscription-setup'

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'server') {
      throw new Error('Unknown environment')
    }
    return { id, pairingRevision: 8 }
  }
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../requests/runtime-environment-transport-routing', () => ({
  subscribeRuntimeEnvironment: async (
    ...[, , method, , , callbacks]: Parameters<typeof subscribeRuntimeEnvironment>
  ) => {
    // An old server, which needs a socket for each of these.
    if (method !== 'terminal.multiplex') {
      callbacks.onOwnSocket?.()
    }
    if (method === 'notifications.subscribe') {
      await new Promise(() => {})
    }
    return { requestId: 'stream', close() {}, sendBinary: () => true }
  }
}))

it('rejects a relayed terminal from revision 7 before opening its parent at revision 8', async () => {
  const subscription = subscribeRuntimeEnvironmentForDocument(
    {
      getUserDataPath: () => '/data',
      remoteRuntimeSubscriptions: new Map(),
      pendingSubscriptions: new Map(),
      recordLayoutFrame() {}
    },
    {
      hostId: 1,
      isCurrent: () => true,
      isGone: () => false,
      send() {},
      watchRetirement: () => ({ signal: new AbortController().signal, dispose() {} })
    },
    {
      selector: 'relayed-wsl:server:wsl%3AUbuntu',
      method: 'terminal.multiplex',
      expectedEnvironmentPairingRevision: 7
    }
  )
  await expect(subscription).rejects.toThrow(/pairing changed/)
})

it('tells the window to reopen a terminal whose stream was still opening', async () => {
  const pendingSubscriptions = new Map<string, PendingRuntimeSubscription>()
  const remoteRuntimeSubscriptions = new Map()
  const send = vi.fn()
  const subscription = subscribeRuntimeEnvironmentForDocument(
    {
      getUserDataPath: () => '/data',
      remoteRuntimeSubscriptions,
      pendingSubscriptions,
      recordLayoutFrame() {}
    },
    {
      hostId: 1,
      isCurrent: () => true,
      isGone: () => false,
      send,
      watchRetirement: () => ({ signal: new AbortController().signal, dispose() {} })
    },
    {
      selector: 'server',
      subscriptionId: 'terminals',
      method: 'terminal.multiplex',
      expectedEnvironmentPairingRevision: 8
    }
  )
  closeSubscriptions(pendingSubscriptions, 'server')
  await subscription.catch(() => {})
  expect(send.mock.calls.map(([, event]) => event)).toEqual([
    { subscriptionId: 'terminals', type: 'close' }
  ])
  expect(remoteRuntimeSubscriptions.size).toBe(0)
})

it.each([
  ['open', 'files.watch', 0],
  ['still opening', 'notifications.subscribe', 1]
])(
  'reopens a stream on an old server that is %s when its address dies',
  async (_state, method, where) => {
    const kept = [new Map(), new Map()]
    const send = vi.fn()
    void subscribeRuntimeEnvironmentForDocument(
      {
        getUserDataPath: () => '/data',
        remoteRuntimeSubscriptions: kept[0],
        pendingSubscriptions: kept[1],
        recordLayoutFrame() {}
      },
      {
        hostId: 1,
        isCurrent: () => true,
        isGone: () => false,
        send,
        watchRetirement: () => ({ signal: new AbortController().signal, dispose() {} })
      },
      { selector: 'server', subscriptionId: 'feed', method }
    )
    await vi.waitFor(() => expect(kept[where].get('feed')?.ownSocket).toBe(true))
    closeStreamsLeftBehind(kept, 'server', 'all')
    expect(send.mock.lastCall?.[1]).toEqual({ subscriptionId: 'feed', type: 'close' })
  }
)
