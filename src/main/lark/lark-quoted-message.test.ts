// End-to-end Feishu/Lark quoted-parent reply tests through real LarkHostService + FakeLarkServer.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer, type FakeLarkAppConfig } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'

const APP_ID = 'cli_c1d2e3f4a5b60009'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG_A = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(3)])
const PNG_B = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(9)])

type RecordedDelivery = {
  externalId: string
  text: string
  images?: readonly string[]
  asker?: ConnectorAsker
}

describe('Lark quoted parent replies (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let storeDir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-quote-'))
    storeDir = mkdtempSync(join(tmpdir(), 'lark-quote-store-'))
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
    setAgentSessionAttachmentStore(null)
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
    rmSync(storeDir, { recursive: true, force: true })
  })

  async function boot(
    appOverrides: Partial<FakeLarkAppConfig> = {},
    allowedGroups: string[] = ['oc_allowed_grp']
  ) {
    server = new FakeLarkServer()
    const appConfig: FakeLarkAppConfig = {
      appId: APP_ID,
      appSecret: 'sec_quote_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ...appOverrides
    }
    server.registerApp(appConfig)
    await server.start()

    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)

    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [
        { id: 'ou_member_kai', name: 'Kai', source: 'lark', workspaceId: APP_ID },
        ...allowedGroups.map((id) => ({
          id,
          name: 'Allowed Group',
          kind: 'group' as const,
          source: 'lark' as const,
          workspaceId: APP_ID
        }))
      ]
    })
    const linked = new Set<string>()
    const deliveries: RecordedDelivery[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string; images?: readonly string[]; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker>
      ) => {
        const asker = await prepare?.()
        linked.add(key.externalId)
        deliveries.push({
          externalId: key.externalId,
          text: input.prompt,
          images: input.images,
          asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string; images?: readonly string[]; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker>
      ) => {
        const asker = await prepare?.()
        deliveries.push({
          externalId: key.externalId,
          text: msg.text,
          images: msg.images,
          asker
        })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const outbox = makeFakeJournal()

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      getBots: () => [bot],
      isEnabled: () => true
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_ID,
      appSecret: 'sec_quote_1',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_mira',
      ownerName: 'Mira'
    })
    service.stateStore.recordSeenPerson(APP_ID, 'ou_teammate_dev', 'Devon', 1_700_000_000_000)
    await service.start()
    await server.waitForClient(APP_ID)
    return { server, service, appConfig, deliveries, outbox }
  }

  it('skips quoted images from non-admitted senders with a plain note in groups and DMs, while allowing own DM quotes', async () => {
    const { server: srv, deliveries } = await boot(
      {
        messagesById: {
          om_outsider_img: [
            {
              message_id: 'om_outsider_img',
              chat_id: 'oc_private_grp',
              msg_type: 'post',
              sender: { id: 'ou_outsider_paz', sender_type: 'user' },
              body: {
                content: JSON.stringify({
                  title: '',
                  content: [
                    [
                      { tag: 'text', text: 'See screenshot ' },
                      { tag: 'img', image_key: 'img_outsider_1' }
                    ]
                  ]
                })
              }
            }
          ],
          om_bot_img: [
            {
              message_id: 'om_bot_img',
              chat_id: 'oc_dm_mira',
              msg_type: 'image',
              sender: { id: 'ou_bot_scout', sender_type: 'app' },
              body: { content: JSON.stringify({ image_key: 'img_bot_1' }) }
            }
          ],
          om_own_dm_img: [
            {
              message_id: 'om_own_dm_img',
              chat_id: 'oc_dm_mira',
              msg_type: 'image',
              sender: { id: 'ou_owner_mira', sender_type: 'user' },
              body: { content: JSON.stringify({ image_key: 'img_own_1' }) }
            }
          ]
        }
      },
      [] // no allowed groups
    )
    srv.addResource('om_outsider_img', 'img_outsider_1', { bytes: PNG_A, contentType: 'image/png' })
    srv.addResource('om_bot_img', 'img_bot_1', { bytes: PNG_A, contentType: 'image/png' })
    srv.addResource('om_own_dm_img', 'img_own_1', { bytes: PNG_B, contentType: 'image/png' })

    // 1) Group not on "Who can ask": outsider's text arrives quoted, image is never downloaded.
    await srv.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_reply',
        parent_id: 'om_outsider_img',
        root_id: 'om_outsider_img',
        chat_id: 'oc_private_grp',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 summarize' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.images).toBeUndefined()
    expect(deliveries[0]!.asker?.context).toEqual([
      { kind: 'quoted', name: 'ou_outsider_paz', noAccess: true, text: 'See screenshot [image]' }
    ])
    expect(deliveries[0]!.asker?.note).toContain('Skipped attachments from the quoted message')
    expect(srv.resourceRequests).toEqual([])
    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_grp_reply' &&
          op.content?.includes('Skipped attachments from the quoted message')
      )
    ).toBe(true)

    // 2) DM reply to bot's image: skipped with note, never downloaded.
    await srv.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_reply_bot',
        parent_id: 'om_bot_img',
        chat_id: 'oc_dm_mira',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'what is this?' })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.images).toBeUndefined()
    expect(deliveries[1]!.asker?.context).toEqual([
      { kind: 'quoted', name: 'Scout', text: '[image]' }
    ])
    expect(deliveries[1]!.asker?.note).toContain('Skipped attachments from the quoted message')
    expect(srv.resourceRequests).toEqual([])

    // 3) DM reply to owner's own earlier image: downloaded and passed through.
    await srv.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_reply_own',
        parent_id: 'om_own_dm_img',
        chat_id: 'oc_dm_mira',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'inspect this screenshot' })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]!.images).toHaveLength(1)
    expect(Buffer.from(readFileSync(deliveries[2]!.images![0]!))).toEqual(PNG_B)
    expect(deliveries[2]!.asker?.text).toBe('inspect this screenshot')
    const ownQuoted = deliveries[2]!.asker?.context[0]
    expect(ownQuoted).toMatchObject({ kind: 'quoted', name: 'Mira' })
    expect(ownQuoted && 'text' in ownQuoted ? ownQuoted.text : '').toContain(
      `saved at ${deliveries[2]!.images![0]!}`
    )
  })

  it('keeps a photo ahead of the text sent after it without holding up other chats', async () => {
    const { server: srv, service: host, deliveries } = await boot()
    host.stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'om_group_ask',
      rootMessageId: 'om_group_ask',
      chatId: 'oc_allowed_grp',
      botId: 'bot-scout'
    })
    const download = LarkRestClient.prototype.downloadMessageResource
    const held = Promise.withResolvers<void>()
    const downloads = vi
      .spyOn(LarkRestClient.prototype, 'downloadMessageResource')
      .mockImplementation(async function (this: LarkRestClient, ...args) {
        await held.promise
        return download.apply(this, args)
      })
    const push = (id: string, chat: object, text?: string, openId = 'ou_owner_mira') => {
      srv.addResource(id, 'img_shot', { bytes: PNG_A, contentType: 'image/png' })
      return srv.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: id,
          ...chat,
          message_type: text ? 'text' : 'image',
          content: JSON.stringify(text ? { text } : { image_key: 'img_shot' })
        }
      })
    }
    const direct = { chat_id: 'oc_dm_mira', chat_type: 'p2p' }
    const plainReply = {
      chat_id: 'oc_allowed_grp',
      chat_type: 'group',
      root_id: 'om_group_ask',
      parent_id: 'om_group_ask'
    }
    await push('om_dm_photo', direct)
    await push('om_dm_text', direct, 'What is wrong here?')
    await push('om_group_photo', plainReply)
    await push('om_group_text', plainReply, 'What is wrong here?')
    await push('om_kai', { chat_id: 'oc_dm_kai', chat_type: 'p2p' }, 'Hello', 'ou_member_kai')
    await vi.waitFor(() => expect(deliveries.map((d) => d.text)).toContain('Hello'))
    await vi.waitFor(() => expect(downloads).toHaveBeenCalledTimes(2))
    held.resolve()
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    const received = (container: string) =>
      deliveries
        .filter((d) => d.externalId === `${APP_ID}:${container}`)
        .map((d) => (d.images?.length ? 'photo' : d.text))
    expect(received('oc_dm_mira')).toEqual(['photo', 'What is wrong here?'])
    expect(received('om_group_ask')).toEqual(['photo', 'What is wrong here?'])
  })

  it.each([
    [
      234009,
      'Lack of necessary permissions.',
      "Could not read image: files can't be downloaded in external groups. Paste its text instead.",
      'files cannot be downloaded in external groups'
    ],
    [
      234038,
      'Do not allow downloading of message resources in restricted mode.',
      'Could not read image: downloads are restricted for this message or group.',
      'downloads are restricted for this message or group'
    ]
  ])(
    'says why Lark refused a picture (code %i) and still answers the text',
    async (code, msg, notice, reason) => {
      const { server: srv, deliveries } = await boot()
      srv.addResource('om_plan', 'img_plan', {
        status: 400,
        bytes: Buffer.from(JSON.stringify({ code, msg })),
        contentType: 'application/json'
      })
      await srv.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
        message: {
          message_id: 'om_plan',
          chat_id: 'oc_allowed_grp',
          chat_type: 'group',
          message_type: 'post',
          content: JSON.stringify({
            title: '',
            content: [
              [
                { tag: 'at', user_id: '@_user_1' },
                { tag: 'text', text: ' check this plan' }
              ],
              [{ tag: 'img', image_key: 'img_plan' }]
            ]
          }),
          mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
        }
      })
      await vi.waitFor(() => expect(deliveries).toHaveLength(1))
      expect(deliveries[0]!.text).toBe(`check this plan\n\n[file: image, not attached: ${reason}]`)
      expect(
        srv.ops.some(
          (op) => op.kind === 'reply' && op.targetId === 'om_plan' && op.content?.includes(notice)
        )
      ).toBe(true)
    }
  )
})
