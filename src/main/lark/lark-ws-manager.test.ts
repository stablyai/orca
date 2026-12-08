import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkStateStore } from './lark-state-store'
import type { LarkCardActionEvent, LarkInboundMessageEvent } from './lark-ws-events'
import { LarkWsManager } from './lark-ws-manager'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'

describe('LarkWsManager with FakeLarkServer', () => {
  const servers: FakeLarkServer[] = []
  const managers: LarkWsManager[] = []
  const stores: LarkStateStore[] = []

  afterEach(async () => {
    for (const manager of managers.splice(0)) {
      manager.disconnectAll()
    }
    for (const store of stores.splice(0)) {
      store.close()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
  })

  async function setupHarness(enabled = true) {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await server.start()
    servers.push(server)

    const store = new LarkStateStore(':memory:')
    stores.push(store)

    const messages: LarkInboundMessageEvent[] = []
    const cardActions: LarkCardActionEvent[] = []
    let slowHandlerMs = 0

    const manager = new LarkWsManager({
      stateStore: store,
      isEnabled: () => enabled,
      handlers: {
        onMessage: async (evt) => {
          if (slowHandlerMs > 0) {
            await new Promise((r) => setTimeout(r, slowHandlerMs))
          }
          messages.push(evt)
        },
        onCardAction: async (evt) => {
          cardActions.push(evt)
          return { toast: { type: 'success', content: 'Handled' } }
        }
      }
    })
    managers.push(manager)

    return {
      server,
      store,
      manager,
      messages,
      cardActions,
      setSlowHandlerMs: (ms: number) => {
        slowHandlerMs = ms
      }
    }
  }

  it('never starts a WebSocket while lark-switch is OFF', async () => {
    const { server, manager } = await setupHarness(false)
    const started = await manager.connectApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      domainOverride: server.baseUrl
    })
    expect(started).toBe(false)
    expect(manager.connectedAppIds()).toEqual([])
    expect(server.connectCounts.get(APP_SCOUT) ?? 0).toBe(0)
  })

  it('connects, ACKs messages under 3s despite slow handler, deduplicates message_id, and returns card action toast', async () => {
    const { server, manager, messages, cardActions, setSlowHandlerMs } = await setupHarness(true)
    setSlowHandlerMs(250)

    const started = await manager.connectApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      domainOverride: server.baseUrl
    })
    expect(started).toBe(true)
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(() => expect(manager.getConnectionState(APP_SCOUT)).toBe('connected'))

    const msgPayload = {
      sender: { sender_id: { open_id: 'ou_owner_1' }, sender_type: 'user' },
      message: {
        message_id: 'om_dup_test_1',
        chat_id: 'oc_dm_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello scout' })
      }
    }

    // First delivery: ACKs immediately (< 200ms) even though downstream handler takes 250ms.
    const ack1 = await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', msgPayload, {
      eventId: 'evt_first'
    })
    expect(ack1.ackCode).toBe(200)
    expect(ack1.latencyMs).toBeLessThan(200)

    // Duplicate message_id with a DIFFERENT event_id: must be deduplicated!
    const ack2 = await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', msgPayload, {
      eventId: 'evt_retry_different_id'
    })
    expect(ack2.ackCode).toBe(200)

    await new Promise((r) => setTimeout(r, 320))
    expect(messages).toHaveLength(1)
    expect(messages[0]?.messageId).toBe('om_dup_test_1')

    // Card callback action: returns toast inside protobuf ACK.
    const cardAck = await server.pushEvent(APP_SCOUT, 'card.action.trigger', {
      operator: { open_id: 'ou_owner_1' },
      token: 'tok_cb_1',
      action: { tag: 'button', value: { action: 'answer', promptId: 'p1', optionId: 'allow' } },
      context: { open_message_id: 'om_card_1', open_chat_id: 'oc_dm_1' }
    })
    expect(cardAck.ackCode).toBe(200)
    expect(cardAck.ackData).toEqual({ toast: { type: 'success', content: 'Handled' } })
    expect(cardActions).toHaveLength(1)
    expect(cardActions[0]?.actionValue).toEqual({
      action: 'answer',
      promptId: 'p1',
      optionId: 'allow'
    })
  })

  it('reconnects automatically after forced disconnect and isolates disconnect per appId', async () => {
    const { server, manager, messages } = await setupHarness(true)

    await manager.connectApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      domainOverride: server.baseUrl
    })
    await manager.connectApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      domainOverride: server.baseUrl
    })
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    // Force drop Scout's WS -> SDK auto-reconnects using server's fast test reconnect interval.
    server.forceDisconnect(APP_SCOUT)
    await new Promise((r) => setTimeout(r, 50))
    await server.waitForClient(APP_SCOUT, 5_000)
    expect(server.connectCounts.get(APP_SCOUT)).toBeGreaterThanOrEqual(2)

    const ackAfterReconnect = await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_1' }, sender_type: 'user' },
      message: {
        message_id: 'om_after_reconnect',
        chat_id: 'oc_dm_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'still alive' })
      }
    })
    expect(ackAfterReconnect.ackCode).toBe(200)
    await new Promise((r) => setTimeout(r, 50))
    expect(messages.map((m) => m.messageId)).toContain('om_after_reconnect')

    // Disconnecting Scout leaves Pip connected.
    await vi.waitFor(() => expect(manager.getConnectionState(APP_PIP)).toBe('connected'))
    manager.disconnectApp(APP_SCOUT)
    expect(manager.getConnectionState(APP_SCOUT)).toBe('disconnected')
    expect(manager.getConnectionState(APP_PIP)).toBe('connected')
  })
})
