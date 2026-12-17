import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { hostReadClient } from './host-read-client'
import { invalidateHostSettingsCache, readHostSettingsReply } from './host-settings-query'
import {
  nativeChatCiResultLinesRead,
  nativeChatQueueFollowUpsRead
} from '../session/native-chat/preferences/mobile-native-chat-host-preference-operations'
import { newTabSettingsRead } from '../session/agent-launch/mobile-new-tab-settings-operations'
import { settingsRead } from '../settings/mobile-settings-read-operations'

function makeClient(respond: (n: number) => Promise<RpcResponse>) {
  let calls = 0
  let connectedAt = 1_000
  let state: 'connected' | 'reconnecting' = 'connected'
  const noop = () => {}
  const client: RpcClient = {
    sendRequest: vi.fn(() => respond(++calls)),
    subscribe: vi.fn(() => noop),
    updateTerminalSubscriptionViewport: noop,
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => connectedAt,
    getLastInboundAt: () => connectedAt,
    probeLivenessNow: noop,
    getGeneration: () => 1,
    onStateChange: () => noop,
    notifyForeground: noop,
    close: noop
  }
  return {
    client,
    calls: () => calls,
    reconnect: () => (connectedAt += 10_000),
    drop: () => (state = 'reconnecting')
  }
}

it('coalesces settings.get per delivery contract, invalidates cleanly, and never caches failures', async () => {
  const resolvers: ((reply: RpcResponse) => void)[] = []
  const { client, calls, reconnect } = makeClient((n) =>
    n === 1
      ? new Promise((r) => resolvers.push(r))
      : n === 4
        ? Promise.reject(new Error('down'))
        : Promise.resolve(
            n === 5
              ? { id: '5', ok: false, error: { code: 'refused', message: 'no' } }
              : {
                  id: `${n}`,
                  ok: true,
                  result: { settings: { nativeChatQueueFollowUps: n === 2 } }
                }
          )
  )
  const readView = hostReadClient(client)
  const failFastBurst = Promise.all([
    nativeChatQueueFollowUpsRead.request(readView),
    nativeChatCiResultLinesRead.request(readView),
    newTabSettingsRead.request(readView),
    readHostSettingsReply(readView)
  ])
  expect(calls()).toBe(1)
  // A queueing base-client caller takes the fail-fast flight's answer.
  const queued = settingsRead.request(client)
  expect(calls()).toBe(1)
  const first: RpcResponse = {
    id: '1',
    ok: true,
    result: { settings: { nativeChatQueueFollowUps: true } }
  }
  resolvers[0]!(first)
  expect(nativeChatQueueFollowUpsRead.interpret((await failFastBurst)[0])).toEqual({
    accepted: true,
    value: true
  })
  await expect(queued).resolves.toBe(first)
  await readHostSettingsReply(readView)
  expect(calls()).toBe(1)
  invalidateHostSettingsCache(client)
  await nativeChatQueueFollowUpsRead.request(readView)
  expect(calls()).toBe(2)
  reconnect()
  await readHostSettingsReply(readView)
  expect(calls()).toBe(3)
  invalidateHostSettingsCache(client)
  await expect(readHostSettingsReply(readView)).rejects.toThrow('down')
  expect(calls()).toBe(4)
  await readHostSettingsReply(readView)
  expect(calls()).toBe(5)
  await readHostSettingsReply(readView)
  expect(calls()).toBe(6)
})

it('sends a queued reader its own settings.get when the fail-fast read it joined fails on a live connection', async () => {
  const settled: ((reply: RpcResponse) => void)[] = []
  const rejected: ((error: Error) => void)[] = []
  const own: RpcResponse = { id: 'own', ok: true, result: { settings: {} } }
  const { client, calls, drop } = makeClient((n) =>
    n === 2 || n === 4
      ? Promise.resolve(own)
      : new Promise((resolve, reject) => {
          settled.push(resolve)
          rejected.push(reject)
        })
  )
  const readView = hostReadClient(client)
  const refused = settingsRead.request(readView)
  const afterRefusal = settingsRead.request(client)
  expect(calls()).toBe(1)
  settled[0]!({ id: '1', ok: false, error: { code: 'refused', message: 'no' } })
  await expect(refused).resolves.toMatchObject({ ok: false })
  await expect(afterRefusal).resolves.toBe(own)
  expect(calls()).toBe(2)

  const timedOut = settingsRead.request(readView)
  const afterTimeout = settingsRead.request(client)
  expect(calls()).toBe(3)
  rejected[1]!(new Error('Request timed out'))
  await expect(timedOut).rejects.toThrow('Request timed out')
  await expect(afterTimeout).resolves.toBe(own)
  expect(calls()).toBe(4)

  // A drop rejects every joined reader once, as each one's own read would have been.
  const dropped = settingsRead.request(readView)
  const afterDrop = [settingsRead.request(client), settingsRead.request(client)]
  expect(calls()).toBe(5)
  drop()
  rejected[2]!(new Error('Connection interrupted'))
  await expect(dropped).rejects.toThrow('Connection interrupted')
  await expect(Promise.allSettled(afterDrop)).resolves.toMatchObject([
    { status: 'rejected' },
    { status: 'rejected' }
  ])
  expect(calls()).toBe(5)
})
