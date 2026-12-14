import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import type { DingTalkInboundMessage } from './dingtalk-message-text'
import { DingTalkStateStore } from './dingtalk-state-store'
import { DingTalkStreamManager } from './dingtalk-stream-manager'

const CLIENT = 'dingscouttest0001'
const SECRET = 'sec_scout'

const NOW = 1_800_000_000_000

function robotMessage(msgId: string, text: string, createAt = NOW) {
  return {
    msgId,
    conversationId: 'cidDmOwner+/=',
    conversationType: '1',
    senderStaffId: 'staff_owner',
    senderNick: 'Maya',
    chatbotUserId: '$:LWCP_v1:$bot',
    msgtype: 'text',
    text: { content: text },
    createAt
  }
}

describe('DingTalk Stream connection', () => {
  const servers: FakeDingTalkServer[] = []
  const managers: DingTalkStreamManager[] = []
  const dirs: string[] = []

  afterEach(async () => {
    managers.splice(0).forEach((m) => m.disconnectAll())
    for (const s of servers.splice(0)) {
      await s.close()
    }
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })

  async function setup(stateStore = new DingTalkStateStore()) {
    const server = new FakeDingTalkServer()
    server.registerApp(CLIENT, SECRET)
    await server.start()
    servers.push(server)
    const received: DingTalkInboundMessage[] = []
    const states: string[] = []
    const manager = new DingTalkStreamManager({
      stateStore,
      isEnabled: () => true,
      now: () => NOW,
      onMessage: (m) => {
        received.push(m)
      },
      onStateChange: (_id, state) => states.push(state),
      failedRestartDelayMs: 50,
      clientOptions: { backoffBaseMs: 10 }
    })
    managers.push(manager)
    return { server, manager, received, states }
  }

  it('ACKs every frame once and delivers a re-delivered msgId only once, even after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dingtalk-stream-'))
    dirs.push(dir)
    const file = join(dir, 'dingtalk-state.json')
    const store = new DingTalkStateStore(file, { persistDebounceMs: 1 })
    await store.load()
    const { server, manager, received } = await setup(store)
    manager.connectApp({ clientId: CLIENT, clientSecret: SECRET, baseUrl: server.baseUrl })
    // The ticket has + / = in it: it only reaches the gateway if the client URL-encodes it.
    await server.waitForClient(CLIENT)

    const first = await server.pushMessage(CLIENT, robotMessage('msg-1', 'hello'), 'frame-a')
    expect(first).toMatchObject({ code: 200, data: '{"success":true}' })
    // Gateway re-delivery: new frame id, same business msgId.
    await server.pushMessage(CLIENT, robotMessage('msg-1', 'hello'), 'frame-b')
    // Same frame twice on one connection.
    await server.pushMessage(CLIENT, robotMessage('msg-2', 'second'), 'frame-c')
    await server.pushMessage(CLIENT, robotMessage('msg-2', 'second'), 'frame-c')
    await vi.waitFor(() => expect(received.map((m) => m.msgId)).toEqual(['msg-1', 'msg-2']))
    expect(server.acks.filter((a) => a.messageId === 'frame-c')).toHaveLength(2)

    await store.flush()
    manager.disconnectAll()
    const reloaded = new DingTalkStateStore(file)
    await reloaded.load()
    const again = await setup(reloaded)
    again.manager.connectApp({
      clientId: CLIENT,
      clientSecret: SECRET,
      baseUrl: again.server.baseUrl
    })
    await again.server.waitForClient(CLIENT)
    await again.server.pushMessage(CLIENT, robotMessage('msg-1', 'hello'), 'frame-d')
    await again.server.pushMessage(CLIENT, robotMessage('msg-3', 'new'), 'frame-e')
    await vi.waitFor(() => expect(again.received.map((m) => m.msgId)).toEqual(['msg-3']))
  })

  it('drops stale messages but still ACKs them, echoes pings, and reconnects on disconnect', async () => {
    const { server, manager, received } = await setup()
    manager.connectApp({ clientId: CLIENT, clientSecret: SECRET, baseUrl: server.baseUrl })
    await server.waitForClient(CLIENT)
    const stale = await server.pushMessage(
      CLIENT,
      robotMessage('msg-old', 'old', NOW - 31 * 60 * 1_000)
    )
    expect(stale.code).toBe(200)
    const ping = await server.pushSystem(CLIENT, 'ping', '{"opaque":"p1"}')
    expect(ping.data).toBe('{"opaque":"p1"}')
    await server.pushSystem(CLIENT, 'disconnect')
    await server.waitForClient(CLIENT, 2)
    await vi.waitFor(() => expect(server.openSockets.get(CLIENT)?.size).toBe(1))
    // Restarting the same robot replaces its socket instead of opening a second one.
    manager.connectApp({ clientId: CLIENT, clientSecret: SECRET, baseUrl: server.baseUrl })
    await server.waitForClient(CLIENT, 3)
    await vi.waitFor(() => expect(server.openSockets.get(CLIENT)?.size).toBe(1))
    await server.pushMessage(CLIENT, robotMessage('msg-new', 'fresh'))
    await vi.waitFor(() => expect(received.map((m) => m.msgId)).toEqual(['msg-new']))
  })

  it('reports rejected credentials as auth_error and stays failed across background retries', async () => {
    const { server, manager, states } = await setup()
    manager.connectApp({ clientId: CLIENT, clientSecret: 'wrong', baseUrl: server.baseUrl })
    await vi.waitFor(() => expect(manager.getConnectionState(CLIENT)).toBe('failed'))
    expect(manager.getFailureReason(CLIENT)).toBe('auth_error')
    // The background retry fails again and the card never blinks back to connecting.
    await vi.waitFor(() =>
      expect(
        manager.getConnectionHistory(CLIENT).filter((h) => h.state === 'failed').length
      ).toBeGreaterThanOrEqual(2)
    )
    expect(manager.getConnectionState(CLIENT)).toBe('failed')
    expect(states.filter((s) => s === 'connecting')).toHaveLength(1)
  })

  it('reconnects after the socket drops', async () => {
    const { server, manager } = await setup()
    manager.connectApp({ clientId: CLIENT, clientSecret: SECRET, baseUrl: server.baseUrl })
    await server.waitForClient(CLIENT)
    server.dropClient(CLIENT)
    await server.waitForClient(CLIENT, 2)
    await vi.waitFor(() => expect(manager.getConnectionState(CLIENT)).toBe('connected'))
  })
})
