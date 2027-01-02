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
    let gate: Promise<void> | null = null
    const moving = { now: false }

    const manager = new LarkWsManager({
      stateStore: store,
      isEnabled: () => enabled,
      turnsAway: () => moving.now,
      handlers: {
        onMessage: async (evt) => {
          if (gate) {
            await gate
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
      moving,
      cardActions,
      blockMessageHandler: () => {
        let release!: () => void
        gate = new Promise<void>((resolve) => {
          release = resolve
        })
        return () => {
          gate = null
          release()
        }
      }
    }
  }

  // Lark sends a refused message again, to whichever computer has the bot then.
  it('refuses a message while its bot is being moved, and takes it when it comes again', async () => {
    const { server, manager, messages, moving } = await setupHarness(true)
    await manager.connectApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      domainOverride: server.baseUrl
    })
    await server.waitForClient(APP_SCOUT)
    const push = () =>
      server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_1' }, sender_type: 'user' },
        message: {
          message_id: 'om_moving_1',
          chat_id: 'oc_dm_1',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: 'hello scout' })
        }
      })
    moving.now = true
    expect((await push()).ackCode).toBe(500)
    moving.now = false
    expect((await push()).ackCode).toBe(200)
    await vi.waitFor(() => expect(messages).toHaveLength(1))
  })

  it('connects, ACKs messages immediately while handler is blocked, deduplicates message_id, and returns card action toast', async () => {
    const { server, manager, messages, cardActions, blockMessageHandler } = await setupHarness(true)
    const releaseHandler = blockMessageHandler()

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

    // ACKs immediately while downstream handler is still blocked on the gate.
    const ack1 = await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', msgPayload, {
      eventId: 'evt_first'
    })
    expect(ack1.ackCode).toBe(200)
    expect(messages).toHaveLength(0)

    // Duplicate message_id with a different event_id must be deduplicated.
    const ack2 = await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', msgPayload, {
      eventId: 'evt_retry_different_id'
    })
    expect(ack2.ackCode).toBe(200)

    releaseHandler()
    await vi.waitFor(() => expect(messages).toHaveLength(1))
    expect(messages[0]?.messageId).toBe('om_dup_test_1')

    // Card callback action returns toast inside protobuf ACK.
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
})
