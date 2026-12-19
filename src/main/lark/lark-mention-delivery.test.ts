import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Lark native mention delivery', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('folds the status card and sends native <at> text when group replies resolve @-mentions, while plain replies send Card 2.0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-mentions-int-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chats: [
        {
          chatId: 'oc_handoff',
          name: 'Handoff',
          members: [{ openId: 'ou_owner_ada', name: 'Ada' }],
          bots: [
            { openId: 'ou_bot_scout', name: 'Scout', appId: APP_SCOUT },
            { openId: 'ou_bot_pip', name: 'Pip', appId: APP_PIP }
          ]
        }
      ]
    })
    await server.start()
    servers.push(server)

    const linked = new Set<string>()
    const starts: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
    const seam = {
      watch: () => () => undefined,
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (_host: unknown, key: { externalId: string }) => {
        linked.add(key.externalId)
        starts.push(key.externalId)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    const rows: JournalConnectorReplyRow[] = []
    const sentKeys: { account: string; deliveryId: string }[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...rows],
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const k of keys) {
          sentKeys.push(k)
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => [makeTestBot({ id: 'bot-scout', name: 'Scout' })],
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => journal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(':memory:'),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)

    // 1) Group reply resolving @Pip folds the Thinking card and posts msg_type: 'text' with native <at>.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_handoff_1',
        chat_id: 'oc_handoff',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 hand off to pip' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    const statusCard1 = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_handoff_1'
    )!

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_handoff_1',
      conversation: { source: 'lark', externalId: starts[0]! },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_handoff_1',
        prose: '@Pip please verify the fix.',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(sentKeys).toHaveLength(1))
    const mentionOp = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_handoff_1' && op.msgType === 'text'
    )
    expect(mentionOp?.replyInThread).toBe(true)
    expect(JSON.parse(mentionOp?.content ?? '{}')).toEqual({
      text: '<at user_id="ou_bot_pip">Pip</at> please verify the fix.'
    })
    expect(
      server.ops.some((op) => op.kind === 'patch' && op.messageId === statusCard1.messageId)
    ).toBe(true)
    expect(
      server.ops.some((op) => op.kind === 'delete' && op.messageId === statusCard1.messageId)
    ).toBe(false)
    await vi.waitFor(() =>
      expect(server.deletedReactions).toContainEqual({
        messageId: 'om_handoff_1',
        reactionId: 'rx_1'
      })
    )

    // 2) Group reply without resolved @-mentions folds the status card and posts Card JSON 2.0.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_plain_2',
        chat_id: 'oc_handoff',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 status?' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(2))
    const statusCard2 = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_plain_2'
    )!

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_plain_2',
      conversation: { source: 'lark', externalId: starts[1]! },
      sessionId: 'sess_2',
      epoch: 'ep_1',
      messageId: 'm_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_plain_2',
        prose: 'All checks are green.',
        tookMs: 1_000,
        filledAt: 1_700_000_004_000
      }
    })
    service.repliesFilled()

    await vi.waitFor(() => expect(sentKeys).toHaveLength(2))
    expect(
      server.ops.some((op) => op.kind === 'patch' && op.messageId === statusCard2.messageId)
    ).toBe(true)
    expect(
      server.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_plain_2' &&
          op.msgType === 'interactive' &&
          op.content?.includes('All checks are green.')
      )
    ).toBe(true)
  })
})
