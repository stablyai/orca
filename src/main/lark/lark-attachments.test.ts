// End-to-end Feishu/Lark inbound attachment tests through real LarkHostService + FakeLarkServer.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'

const APP_SCOUT = 'cli_f4a9b2c1d8e70001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(5)])
const PDF = Buffer.from('%PDF-1.7 invented lark report')

describe('Lark inbound attachments (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let storeDir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-attach-'))
    storeDir = mkdtempSync(join(tmpdir(), 'lark-attach-store-'))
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

  async function boot(options: { coldStartStore?: boolean } = {}) {
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_lark_attach_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()

    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    const storeSpy = vi.spyOn(store, 'storeFile')
    const ensureChat = vi.fn(async () => {
      setAgentSessionAttachmentStore(store)
      return null
    })
    if (!options.coldStartStore) {
      setAgentSessionAttachmentStore(store)
    }

    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [{ id: 'ou_member_kai', name: 'Kai', source: 'lark', workspaceId: APP_SCOUT }]
    })
    const linked = new Set<string>()
    const deliveries: {
      externalId: string
      text: string
      images?: readonly string[]
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string; images?: readonly string[] }
      ) => {
        linked.add(key.externalId)
        deliveries.push({ externalId: key.externalId, text: input.prompt, images: input.images })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string; images?: readonly string[] }
      ) => {
        deliveries.push({ externalId: key.externalId, text: msg.text, images: msg.images })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only chat.ensure is exercised for cold-start store init.
        chat: { ensure: ensureChat } as never
      }),
      getBots: () => [bot],
      isEnabled: () => true
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_SCOUT,
      appSecret: 'sec_lark_attach_1',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin'
    })
    await service.start()
    await server.waitForClient(APP_SCOUT)
    return { server, deliveries, storeSpy, ensureChat }
  }

  it('delivers a DM screenshot inline after cold-start store init, handles a captioned post with image, saves a non-image file, and refuses strangers', async () => {
    const { server: srv, deliveries, storeSpy, ensureChat } = await boot({ coldStartStore: true })

    // 1) Screenshot in a DM reaches the turn (cold-start ensureChat initializes store, single write).
    srv.addResource('om_dm_shot', 'img_v2_shot', { bytes: PNG, contentType: 'image/png' })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_shot',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'image',
        content: JSON.stringify({ image_key: 'img_v2_shot' })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(ensureChat).toHaveBeenCalledTimes(1)
    expect(deliveries[0]!.images).toHaveLength(1)
    const shotPath = deliveries[0]!.images![0]!
    expect(shotPath.endsWith('image.png')).toBe(true)
    expect(Buffer.from(readFileSync(shotPath))).toEqual(PNG)
    expect(deliveries[0]!.text).toContain(
      `[image: image.png (image/png, ${PNG.length} bytes), saved at ${shotPath}]`
    )
    expect(storeSpy).toHaveBeenCalledTimes(1)

    // 2) Post with a caption and an image reaches the turn with both caption and inline image.
    srv.addResource('om_post_img', 'img_v2_post', { bytes: PNG, contentType: 'image/png' })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_member_kai' }, sender_type: 'user' },
      message: {
        message_id: 'om_post_img',
        chat_id: 'oc_dm_kai',
        chat_type: 'p2p',
        message_type: 'post',
        content: JSON.stringify({
          title: 'Bug report',
          content: [
            [{ tag: 'text', text: 'Button is clipped here' }],
            [{ tag: 'img', image_key: 'img_v2_post' }]
          ]
        })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.text).toContain('Bug report\nButton is clipped here')
    expect(deliveries[1]!.images).toHaveLength(1)

    // 3) Non-image file is saved and named to the agent (path-only, no inline images).
    srv.addResource('om_pdf', 'file_v2_pdf', { bytes: PDF, contentType: 'application/pdf' })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_pdf',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'file',
        content: JSON.stringify({ file_key: 'file_v2_pdf', file_name: 'quarterly.pdf' })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]!.images).toBeUndefined()
    const pdfMatch = /\[file: quarterly\.pdf \([^)]+\), saved at ([^\]]+)\]/.exec(
      deliveries[2]!.text
    )
    expect(pdfMatch).not.toBeNull()
    expect(Buffer.from(readFileSync(pdfMatch![1]!))).toEqual(PDF)
    expect(readdirSync(storeDir)).toHaveLength(3)

    // 4) Stranger sending an image DM is refused and triggers zero resource downloads.
    const requestsBefore = srv.resourceRequests.length
    srv.addResource('om_stranger_img', 'img_v2_secret', { bytes: PNG, contentType: 'image/png' })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_stranger_eve' }, sender_type: 'user' },
      message: {
        message_id: 'om_stranger_img',
        chat_id: 'oc_dm_eve',
        chat_type: 'p2p',
        message_type: 'image',
        content: JSON.stringify({ image_key: 'img_v2_secret' })
      }
    })
    await vi.waitFor(() =>
      expect(srv.ops.some((op) => op.kind === 'reply' && op.targetId === 'om_stranger_img')).toBe(
        true
      )
    )
    expect(deliveries).toHaveLength(3)
    expect(srv.resourceRequests).toHaveLength(requestsBefore)
  })

  it('caps 5 attachments to 4 with one notice, and skips an oversized HTTP-200 JSON-error file while keeping the rest', async () => {
    const { server: srv, deliveries } = await boot()

    // 1) 5 images in one post -> only first 4 downloaded and attached + 1 consolidated notice.
    for (let i = 1; i <= 5; i += 1) {
      srv.addResource('om_five', `img_v2_${i}`, { bytes: PNG, contentType: 'image/png' })
    }
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_five',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'post',
        content: JSON.stringify({
          content: [
            [
              { tag: 'img', image_key: 'img_v2_1' },
              { tag: 'img', image_key: 'img_v2_2' },
              { tag: 'img', image_key: 'img_v2_3' },
              { tag: 'img', image_key: 'img_v2_4' },
              { tag: 'img', image_key: 'img_v2_5' }
            ]
          ]
        })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.images).toHaveLength(4)
    expect(srv.resourceRequests.filter((r) => r.messageId === 'om_five')).toHaveLength(4)
    const fiveNotices = srv.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_five')
    expect(fiveNotices).toHaveLength(1)
    expect(fiveNotices[0]!.content).toContain(
      'Only the first 4 attachments were attached; send the rest separately.'
    )

    // 2) Oversized file (Lark HTTP-200 JSON error code 234037) gets 1 notice and the valid image still arrives.
    srv.addResource('om_mixed', 'file_v2_huge', {
      status: 200,
      contentType: 'application/json; charset=utf-8',
      bytes: Buffer.from(JSON.stringify({ code: 234037, msg: 'file exceeds limit' }))
    })
    srv.addResource('om_mixed', 'img_v2_good', { bytes: PNG, contentType: 'image/png' })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_mixed',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'post',
        content: JSON.stringify({
          content: [
            [{ tag: 'text', text: 'Check these two' }],
            [
              { tag: 'media', file_key: 'file_v2_huge', file_name: 'recording.mp4' },
              { tag: 'img', image_key: 'img_v2_good' }
            ]
          ]
        })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.text).toContain('Check these two')
    expect(deliveries[1]!.text).toContain('recording.mp4')
    expect(deliveries[1]!.text).toContain('not attached: over the 20 MB limit')
    expect(deliveries[1]!.images).toHaveLength(1)
    const mixedNotices = srv.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_mixed')
    expect(mixedNotices).toHaveLength(1)
    expect(mixedNotices[0]!.content).toContain('Skipped recording.mp4 (over the 20 MB limit).')
  })

  it('hands over a photo before the text sent after it, in a direct message and in a group thread kept by plain replies, without holding up other chats', async () => {
    const { server: srv, deliveries } = await boot()
    service!.stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'om_group_ask',
      rootMessageId: 'om_group_ask',
      chatId: 'oc_group',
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
    const push = (id: string, chatId: string, text: string | null, openId = 'ou_owner_lin') => {
      srv.addResource(id, 'img_v2_shot', { bytes: PNG, contentType: 'image/png' })
      return srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: id,
          chat_id: chatId,
          ...(chatId === 'oc_group'
            ? { chat_type: 'group', root_id: 'om_group_ask', parent_id: 'om_group_ask' }
            : { chat_type: 'p2p' }),
          message_type: text === null ? 'image' : 'text',
          content: JSON.stringify(text === null ? { image_key: 'img_v2_shot' } : { text })
        }
      })
    }
    for (const chat of ['oc_dm_lin', 'oc_group']) {
      await push(`om_photo_${chat}`, chat, null)
      await push(`om_text_${chat}`, chat, 'What is wrong here?')
    }
    await push('om_kai', 'oc_dm_kai', 'Hello', 'ou_member_kai')
    await vi.waitFor(() => expect(deliveries.map((d) => d.text)).toContain('Hello'))
    await vi.waitFor(() => expect(downloads).toHaveBeenCalledTimes(2))
    held.resolve()
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    const received = (container: string) =>
      deliveries
        .filter((d) => d.externalId === `${APP_SCOUT}:${container}`)
        .map((d) => (d.images?.length ? 'photo' : d.text))
    expect(received('oc_dm_lin')).toEqual(['photo', 'What is wrong here?'])
    expect(received('om_group_ask')).toEqual(['photo', 'What is wrong here?'])
  })
})
