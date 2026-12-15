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
  const noop = () => {}
  const client: RpcClient = {
    sendRequest: vi.fn(() => respond(++calls)),
    subscribe: vi.fn(() => noop),
    updateTerminalSubscriptionViewport: noop,
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => connectedAt,
    getLastInboundAt: () => connectedAt,
    probeLivenessNow: noop,
    getGeneration: () => 1,
    onStateChange: () => noop,
    notifyForeground: noop,
    close: noop
  }
  return { client, calls: () => calls, reconnect: () => (connectedAt += 10_000) }
}

it('coalesces settings.get per delivery contract, invalidates cleanly, and never caches failures', async () => {
  const resolvers: ((reply: RpcResponse) => void)[] = []
  const { client, calls, reconnect } = makeClient((n) =>
    n <= 2
      ? new Promise((r) => resolvers.push(r))
      : n === 5
        ? Promise.reject(new Error('down'))
        : Promise.resolve(
            n === 6
              ? { id: '6', ok: false, error: { code: 'refused', message: 'no' } }
              : {
                  id: `${n}`,
                  ok: true,
                  result: { settings: { nativeChatQueueFollowUps: n === 3 } }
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
  // Queueing base-client caller must not join the fail-fast flight.
  const queued = settingsRead.request(client)
  expect(calls()).toBe(2)
  resolvers[0]!({ id: '1', ok: true, result: { settings: { nativeChatQueueFollowUps: true } } })
  resolvers[1]!({ id: '2', ok: true, result: { settings: { nativeChatQueueFollowUps: true } } })
  expect(nativeChatQueueFollowUpsRead.interpret((await failFastBurst)[0])).toEqual({
    accepted: true,
    value: true
  })
  await queued
  await readHostSettingsReply(readView)
  expect(calls()).toBe(2)
  invalidateHostSettingsCache(client)
  await nativeChatQueueFollowUpsRead.request(readView)
  expect(calls()).toBe(3)
  reconnect()
  await readHostSettingsReply(readView)
  expect(calls()).toBe(4)
  invalidateHostSettingsCache(client)
  await expect(readHostSettingsReply(readView)).rejects.toThrow('down')
  expect(calls()).toBe(5)
  await readHostSettingsReply(readView)
  expect(calls()).toBe(6)
  await readHostSettingsReply(readView)
  expect(calls()).toBe(7)
})
