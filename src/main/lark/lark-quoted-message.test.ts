// End-to-end Feishu/Lark quoted-parent reply tests through real LarkHostService + FakeLarkServer.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { setSecretStore } from '#shared/secure-storage/secret-store'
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
      receipts: { known: () => false },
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

  const quotable = (
    id: string,
    chatId: string | undefined,
    sender: object,
    msgType: string,
    content: object
  ) => ({
    message_id: id,
    chat_id: chatId,
    msg_type: msgType,
    sender,
    body: { content: JSON.stringify(content) }
  })
  const person = (id: string) => ({ id, sender_type: 'user' })
  const GROUP = { chat_id: 'oc_private_grp', chat_type: 'group' }
  const DIRECT = { chat_id: 'oc_dm_mira', chat_type: 'p2p' }

  const pushQuote = (
    srv: FakeLarkServer,
    id: string,
    parentId: string,
    chat: object,
    from: string
  ) =>
    srv.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: from }, sender_type: 'user' },
      message: {
        message_id: id,
        parent_id: parentId,
        root_id: parentId,
        ...chat,
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 summarize' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })

  it('includes a quoted picture when the person asking may ask, whoever posted it', async () => {
    const scout = { id: 'ou_bot_scout', sender_type: 'app' }
    const { server: srv, deliveries } = await boot(
      {
        messagesById: {
          om_outsider_img: [
            quotable('om_outsider_img', 'oc_private_grp', person('ou_outsider_paz'), 'post', {
              title: '',
              content: [
                [
                  { tag: 'text', text: 'See screenshot ' },
                  { tag: 'img', image_key: 'img_outsider_1' }
                ]
              ]
            })
          ],
          om_kai_img: [
            quotable('om_kai_img', 'oc_private_grp', person('ou_member_kai'), 'image', {
              image_key: 'img_kai_1'
            })
          ],
          om_bot_img: [
            quotable('om_bot_img', 'oc_private_grp', scout, 'image', { image_key: 'img_bot_1' })
          ],
          om_own_dm_img: [
            quotable('om_own_dm_img', 'oc_dm_mira', person('ou_owner_mira'), 'image', {
              image_key: 'img_own_1'
            })
          ]
        }
      },
      [] // no allowed groups
    )
    const png = (bytes: Buffer) => ({ bytes, contentType: 'image/png' })
    srv.addResource('om_outsider_img', 'img_outsider_1', png(PNG_A))
    srv.addResource('om_kai_img', 'img_kai_1', png(PNG_A))
    srv.addResource('om_bot_img', 'img_bot_1', png(PNG_B))
    srv.addResource('om_own_dm_img', 'img_own_1', png(PNG_B))

    // Someone who may not ask gets nothing, even by quoting a person who may, and is told so alone.
    await pushQuote(srv, 'om_outsider_ask', 'om_kai_img', GROUP, 'ou_outsider_paz')
    await vi.waitFor(() => expect(srv.ops).toHaveLength(1))
    expect(srv.ops[0]).toMatchObject({
      kind: 'private',
      targetId: `${GROUP.chat_id}:ou_outsider_paz`,
      content: expect.stringContaining('owner and people they added can ask')
    })
    expect(deliveries).toEqual([])
    expect(srv.getMessageRequests).toEqual([])
    expect(srv.resourceRequests).toEqual([])

    const receives = async (count: number, bytes: Buffer, quoted: object) => {
      await vi.waitFor(() => expect(deliveries).toHaveLength(count))
      const { images, asker } = deliveries[count - 1]!
      expect(images).toHaveLength(1)
      expect(Buffer.from(readFileSync(images![0]!))).toEqual(bytes)
      expect(asker?.context).toEqual([
        { kind: 'quoted', ...quoted, text: expect.stringContaining(`saved at ${images![0]!}`) }
      ])
      expect(asker?.note ?? '').not.toContain('attachments')
    }
    await pushQuote(srv, 'om_ask_outsider', 'om_outsider_img', GROUP, 'ou_member_kai')
    await receives(1, PNG_A, { name: 'ou_outsider_paz', noAccess: true })
    await pushQuote(srv, 'om_ask_bot', 'om_bot_img', GROUP, 'ou_member_kai')
    await receives(2, PNG_B, { name: 'Scout' })
    await pushQuote(srv, 'om_ask_dm', 'om_own_dm_img', DIRECT, 'ou_owner_mira')
    await receives(3, PNG_B, { name: 'Mira' })
    expect(srv.ops.some((op) => op.content?.includes('Skipped'))).toBe(false)
  })

  it('hands over a long quoted message whole, and says so when one is too long', async () => {
    const whole = `${'Add an export button.\n'.repeat(908)}Staging only, no prod.!!`
    expect(whole).toHaveLength(20_000)
    const text = (id: string, words: string) => [
      quotable(id, 'oc_private_grp', person('ou_member_kai'), 'text', { text: words })
    ]
    const { server: srv, deliveries } = await boot({
      messagesById: { om_long: text('om_long', whole), om_longer: text('om_longer', `${whole}!`) }
    })
    await pushQuote(srv, 'om_ask_long', 'om_long', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.asker?.context).toEqual([{ kind: 'quoted', name: 'Kai', text: whole }])
    await pushQuote(srv, 'om_ask_longer', 'om_longer', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.asker?.context).toEqual([
      { kind: 'quoted', name: 'Kai', text: expect.stringMatching(/\[quoted message truncated\]$/) }
    ])
  })

  it('includes files inside a quoted forward, but none it cannot download or from outside this chat', async () => {
    const paz = person('ou_outsider_paz')
    const { server: srv, deliveries } = await boot(
      {
        messagesById: {
          om_fwd: [
            quotable('om_fwd', 'oc_private_grp', paz, 'merge_forward', {}),
            quotable('om_fwd_child', 'oc_elsewhere', person('ou_outsider_lin'), 'image', {
              image_key: 'img_fwd_1'
            })
          ],
          om_gone_img: [
            quotable('om_gone_img', 'oc_private_grp', paz, 'image', { image_key: 'img_gone_1' })
          ],
          om_other_chat: [
            quotable('om_other_chat', 'oc_elsewhere', paz, 'image', { image_key: 'img_other_1' })
          ],
          om_no_chat: [
            quotable('om_no_chat', undefined, paz, 'image', { image_key: 'img_no_chat_1' })
          ]
        }
      },
      []
    )
    srv.addResource('om_fwd', 'img_fwd_1', { bytes: PNG_A, contentType: 'image/png' })

    await pushQuote(srv, 'om_ask_fwd', 'om_fwd', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(Buffer.from(readFileSync(deliveries[0]!.images![0]!))).toEqual(PNG_A)

    await pushQuote(srv, 'om_ask_gone', 'om_gone_img', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.images ?? []).toEqual([])
    expect(
      srv.ops.some(
        (op) => op.targetId === 'om_ask_gone' && op.content?.includes('Could not download image')
      )
    ).toBe(true)

    // Only a message known to be in this chat is passed on.
    const downloads = srv.resourceRequests.length
    await pushQuote(srv, 'om_ask_other', 'om_other_chat', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    await pushQuote(srv, 'om_ask_no_chat', 'om_no_chat', GROUP, 'ou_owner_mira')
    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    for (const { asker } of deliveries.slice(2)) {
      expect(asker?.context).toEqual([])
      expect(asker?.note).toContain("Couldn't read the quoted message.")
    }
    expect(srv.resourceRequests).toHaveLength(downloads)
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
      "Could not read image: Feishu/Lark didn't allow the download in this external group. Paste its text instead.",
      'Feishu/Lark did not allow the download in this external group'
    ],
    [
      234038,
      'Do not allow downloading of message resources in restricted mode.',
      'Could not read image: downloads are restricted for this message or group.',
      'downloads are restricted for this message or group'
    ]
  ])(
    'says why Lark refused a picture (code %i), sent or forwarded, and still answers the text',
    async (code, msg, notice, reason) => {
      const forwarded = (id: string, imageKey: string) => ({
        message_id: id,
        upper_message_id: 'om_forward',
        msg_type: 'image',
        sender: { id: 'ou_teammate_dev', sender_type: 'user' },
        body: { content: JSON.stringify({ image_key: imageKey }) }
      })
      const { server: srv, deliveries } = await boot({
        messagesById: {
          om_forward: [
            { message_id: 'om_forward', msg_type: 'merge_forward' },
            forwarded('om_child_refused', 'img_plan'),
            forwarded('om_child_only', 'img_child')
          ]
        }
      })
      const refusal = {
        status: 400,
        bytes: Buffer.from(JSON.stringify({ code, msg })),
        contentType: 'application/json'
      }
      srv.addResource('om_plan', 'img_plan', refusal)
      srv.addResource('om_forward', 'img_plan', refusal)
      srv.addResource('om_child_only', 'img_child', { bytes: PNG_A, contentType: 'image/png' })
      const saidWhy = (messageId: string) =>
        srv.ops.some(
          (op) => op.kind === 'reply' && op.targetId === messageId && op.content?.includes(notice)
        )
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
      expect(saidWhy('om_plan')).toBe(true)

      await srv.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
        message: {
          message_id: 'om_forward',
          chat_id: 'oc_dm_mira',
          chat_type: 'p2p',
          message_type: 'merge_forward',
          content: 'Merged and Forwarded Message'
        }
      })
      await vi.waitFor(() => expect(deliveries).toHaveLength(2))
      expect(deliveries[1]!.text).toContain(`[file: image, not attached: ${reason}]`)
      expect(deliveries[1]!.images).toHaveLength(1)
      expect(saidWhy('om_forward')).toBe(true)
      const triedIds = (fileKey: string) =>
        srv.resourceRequests
          .filter((r) => r.fileKey === fileKey && r.messageId !== 'om_plan')
          .map((r) => r.messageId)
      expect(triedIds('img_plan')).toEqual(['om_forward'])
      expect(triedIds('img_child')).toEqual(['om_forward', 'om_child_only'])
    }
  )
})
