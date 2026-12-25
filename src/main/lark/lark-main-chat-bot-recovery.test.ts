// End-to-end delegated-asker (writtenFor) main_chat parentId recovery and permission enforcement tests.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { makeTestBot } from './__tests__/lark-test-bot'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { FakeLarkAppConfig } from './__tests__/fake-lark-http-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { sendOwnLarkAnswer } from './lark-own-answers'
import { LarkRestClient } from './lark-rest-client'

const APP_ID = 'cli_a1b2c3d4e5f60903'
const PIP_APP_ID = 'cli_a1b2c3d4e5f60909'
const SAME_BOT_APP_2 = 'cli_a1b2c3d4e5f60910'
const BOT_OPEN_ID = 'ou_bot_recovery'
const CHAT_ID = 'oc_grp_bot_recovery'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Lark main_chat delegated bot-asker (writtenFor) parent recovery and permissions', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let appConfig: FakeLarkAppConfig | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lark-main-chat-bot-rec-'))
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
    server = new FakeLarkServer()
    appConfig = {
      appId: APP_ID,
      appSecret: 'sec_rec',
      botOpenId: BOT_OPEN_ID,
      botName: 'RecoveryBot',
      messagesById: {
        om_earlier: [
          {
            message_id: 'om_earlier',
            chat_id: CHAT_ID,
            msg_type: 'text',
            sender: { id: 'ou_owner', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Earlier post' }) }
          }
        ]
      }
    }
    server.registerApp(appConfig)
    server.registerApp({
      appId: PIP_APP_ID,
      appSecret: 'sec_pip',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    server.registerApp({
      appId: SAME_BOT_APP_2,
      appSecret: 'sec_same2',
      botOpenId: 'ou_bot_same2',
      botName: 'RecoveryBot2'
    })
    await server.start()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    if (service) {
      service.stop()
      await service.stateStore.flush()
      service = null
    }
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('recovers unpersisted parentId for another Orca bot asking on behalf of an authorized user while denying unauthorized, revoked, self-bot, and untrusted bot requests', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // Start with only ou_revoked as member (NOT Pip, NOT the whole group) so unauthorized/revoked cases fail closed.
    let members: Bot['members'] = [
      { id: 'ou_revoked', name: 'Revoked User', source: 'lark', workspaceId: APP_ID }
    ]
    const bot = makeTestBot({
      id: 'bot-recovery',
      name: 'RecoveryBot',
      larkGroupReplyMode: 'main_chat'
    })
    const pipBot = makeTestBot({ id: 'bot-pip', name: 'Pip', larkGroupReplyMode: 'main_chat' })
    const linked = new Set<string>([`${APP_ID}:om_scout_conv`])
    const deliveries: { kind: 'start' | 'send'; externalId: string; deliveryId: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test seam for start/send capture.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        linked.add(key.externalId)
        deliveries.push({ kind: 'start', externalId: key.externalId, deliveryId })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        deliveries.push({ kind: 'send', externalId: key.externalId, deliveryId })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const host = new LarkHostService({
      userDataPath: dir,
      domainOverride: server!.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [{ ...bot, members }, pipBot],
      isEnabled: () => true
    })
    service = host
    await host.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_ID,
      appSecret: 'sec_rec',
      region: 'feishu',
      botOpenId: BOT_OPEN_ID,
      botName: 'RecoveryBot',
      ownerOpenId: 'ou_owner'
    })
    await host.credentialStore.saveApp({
      botId: pipBot.id,
      appId: PIP_APP_ID,
      appSecret: 'sec_pip',
      region: 'feishu',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      ownerOpenId: 'ou_owner'
    })
    await host.credentialStore.saveApp({
      botId: bot.id,
      appId: SAME_BOT_APP_2,
      appSecret: 'sec_same2',
      region: 'feishu',
      botOpenId: 'ou_bot_same2',
      botName: 'RecoveryBot2',
      ownerOpenId: 'ou_owner'
    })
    await host.start()
    await server!.waitForClient(APP_ID)

    host.stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'om_scout_conv',
      rootMessageId: 'om_scout_conv',
      chatId: CHAT_ID,
      botId: bot.id,
      replyMode: 'main_chat'
    })
    host.stateStore.recordThreadReplyMessage(APP_ID, 'om_scout_conv', 'om_known_scout_card')
    await host.stateStore.flush()

    appConfig!.messagesById!['om_scout_preview'] = [
      {
        message_id: 'om_scout_preview',
        chat_id: CHAT_ID,
        parent_id: 'om_scout_conv',
        root_id: 'om_earlier',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Unpersisted Scout preview' }) }
      }
    ]
    appConfig!.messagesById!['om_scout_preview_grp'] = [
      {
        message_id: 'om_scout_preview_grp',
        chat_id: CHAT_ID,
        parent_id: 'om_scout_conv',
        root_id: 'om_earlier',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Unpersisted Scout preview 2' }) }
      }
    ]
    appConfig!.messagesById!['om_owner_ask_pip'] = [
      {
        message_id: 'om_owner_ask_pip',
        chat_id: CHAT_ID,
        msg_type: 'text',
        sender: { id: 'ou_owner', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Owner asked Pip' }) }
      }
    ]
    appConfig!.messagesById!['om_stranger_ask_pip'] = [
      {
        message_id: 'om_stranger_ask_pip',
        chat_id: CHAT_ID,
        msg_type: 'text',
        sender: { id: 'ou_stranger', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Stranger asked Pip' }) }
      }
    ]
    appConfig!.messagesById!['om_revoked_ask_pip'] = [
      {
        message_id: 'om_revoked_ask_pip',
        chat_id: CHAT_ID,
        msg_type: 'text',
        sender: { id: 'ou_revoked', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Revoked asked Pip' }) }
      }
    ]

    const pushBotMsg = (messageId: string, senderOpenId: string, parentId: string) =>
      server!.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: senderOpenId }, sender_type: 'app' },
        message: {
          message_id: messageId,
          chat_id: CHAT_ID,
          chat_type: 'group',
          message_type: 'text',
          parent_id: parentId,
          root_id: 'om_earlier',
          content: JSON.stringify({ text: '@_user_1 follow up via bot' }),
          mentions: [{ key: '@_user_1', id: { open_id: BOT_OPEN_ID }, name: 'RecoveryBot' }]
        }
      })

    const pushOwnerFollowUp = (messageId: string, parentId: string) =>
      server!.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: CHAT_ID,
          chat_type: 'group',
          message_type: 'text',
          parent_id: parentId,
          root_id: 'om_earlier',
          content: JSON.stringify({ text: 'owner follow-up' })
        }
      })

    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_owner_ask_pip'] },
      async () => 'om_pip_for_owner'
    )
    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_owner_ask_pip'] },
      async () => 'om_pip_for_owner_bound'
    )
    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_stranger_ask_pip'] },
      async () => 'om_pip_for_stranger'
    )
    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_stranger_ask_pip'] },
      async () => 'om_pip_in_members_for_stranger'
    )
    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_stranger_ask_pip'] },
      async () => 'om_pip_in_allowed_group'
    )
    await sendOwnLarkAnswer(
      { appId: PIP_APP_ID, botName: 'Pip', requests: ['om_revoked_ask_pip'] },
      async () => 'om_pip_for_revoked'
    )
    await sendOwnLarkAnswer(
      { appId: SAME_BOT_APP_2, botName: 'RecoveryBot2', requests: ['om_owner_ask_pip'] },
      async () => 'om_same_bot_for_owner'
    )

    // 1. Authorized owner via Pip (NOT in Who can ask) + racing known-card follow-up:
    // MUST recover om_scout_preview -> continue om_scout_conv AND preserve arrival order!
    const previewLookupStarted = Promise.withResolvers<void>()
    const previewLookupRelease = Promise.withResolvers<void>()
    const realGetMessage = LarkRestClient.prototype.getMessage
    vi.spyOn(LarkRestClient.prototype, 'getMessage').mockImplementation(async function (
      this: LarkRestClient,
      messageId,
      opts
    ) {
      if (messageId === 'om_scout_preview') {
        previewLookupStarted.resolve()
        await previewLookupRelease.promise
      }
      if (messageId === 'om_revoked_ask_pip') {
        // Revoke ou_revoked's membership while asLarkAsker is resolving!
        members = []
      }
      return realGetMessage.call(this, messageId, opts)
    })

    await pushBotMsg('om_pip_for_owner', 'ou_bot_pip', 'om_scout_preview')
    await previewLookupStarted.promise
    await pushOwnerFollowUp('om_after_pip_same_conv', 'om_known_scout_card')
    previewLookupRelease.resolve()
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries).toEqual([
      { kind: 'send', externalId: `${APP_ID}:om_scout_conv`, deliveryId: 'om_pip_for_owner' },
      {
        kind: 'send',
        externalId: `${APP_ID}:om_scout_conv`,
        deliveryId: 'om_after_pip_same_conv'
      }
    ])

    // 2. Existing bound conversation via Pip needs ZERO parent recovery lookup for om_known_scout_card.
    const getsBeforeBound = server!.getMessageRequests.length
    await pushBotMsg('om_pip_for_owner_bound', 'ou_bot_pip', 'om_known_scout_card')
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]).toEqual({
      kind: 'send',
      externalId: `${APP_ID}:om_scout_conv`,
      deliveryId: 'om_pip_for_owner_bound'
    })
    expect(
      server!.getMessageRequests
        .slice(getsBeforeBound)
        .filter((r) => r.messageId === 'om_known_scout_card')
    ).toEqual([])

    // 3. Unauthorized asker, revoked member, same-bot second app, untrusted bot, AND allowed-bot-acting-for-stranger:
    // ALL MUST make ZERO parent-recovery getMessage calls AND ZERO dispatches!
    const getsBeforeDenied = server!.getMessageRequests.length
    await pushBotMsg('om_pip_for_stranger', 'ou_bot_pip', 'om_unpersisted_stranger')
    await pushBotMsg('om_pip_for_revoked', 'ou_bot_pip', 'om_unpersisted_revoked')
    await pushBotMsg('om_same_bot_for_owner', 'ou_bot_same2', 'om_unpersisted_self')
    await pushBotMsg('om_evil_ext_bot', 'ou_evil_bot', 'om_unpersisted_evil')
    await pushOwnerFollowUp('om_denied_sync_1', 'om_known_scout_card')
    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    expect(deliveries[3]?.deliveryId).toBe('om_denied_sync_1')

    // Even if Pip itself is listed in Who can ask, writing for an unauthorized stranger MUST still be denied!
    members = [{ id: 'ou_bot_pip', name: 'Pip', kind: 'app', source: 'lark', workspaceId: APP_ID }]
    await pushBotMsg(
      'om_pip_in_members_for_stranger',
      'ou_bot_pip',
      'om_unpersisted_bot_for_stranger'
    )
    await pushOwnerFollowUp('om_denied_sync_2', 'om_known_scout_card')
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    expect(deliveries[4]?.deliveryId).toBe('om_denied_sync_2')
    expect(
      server!.getMessageRequests
        .slice(getsBeforeDenied)
        .filter((r) => r.messageId.startsWith('om_unpersisted_'))
    ).toEqual([])

    // 4. Allowed group membership grants delegated recovery when Pip writes for a group user with @mention.
    members = [
      { id: CHAT_ID, name: 'Allowed Group', kind: 'group', source: 'lark', workspaceId: APP_ID }
    ]
    await pushBotMsg('om_pip_in_allowed_group', 'ou_bot_pip', 'om_scout_preview_grp')
    await vi.waitFor(() => expect(deliveries).toHaveLength(6))
    expect(deliveries[5]).toEqual({
      kind: 'send',
      externalId: `${APP_ID}:om_scout_conv`,
      deliveryId: 'om_pip_in_allowed_group'
    })
  })
})
