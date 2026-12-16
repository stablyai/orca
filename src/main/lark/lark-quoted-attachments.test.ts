// Quoted-reply attachments through real LarkHostService + FakeLarkServer.
import { mkdtempSync, rmSync } from 'node:fs'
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
import { QUOTED_AUTHOR_DENIED } from './lark-quoted-attachments'
import { LarkRestClient } from './lark-rest-client'

const APP = 'cli_f4a9b2c1d8e70002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(7)])
const NOTES = Buffer.from('invented meeting notes')
const BOT_MENTION = [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]

const json = (body: unknown) => Buffer.from(JSON.stringify(body))
// The fake serves GET /messages/:id from the resource registered under file key ''.
const fileMessage = (
  messageId: string,
  chatId: string,
  sender: { id: string; type?: 'user' | 'app' },
  overrides: Record<string, unknown> = {}
) => ({
  bytes: json({
    code: 0,
    data: {
      items: [
        {
          message_id: messageId,
          chat_id: chatId,
          msg_type: 'file',
          deleted: false,
          body: {
            content: JSON.stringify({ file_key: `file_${messageId}`, file_name: 'notes.txt' })
          },
          sender: { id: sender.id, id_type: 'open_id', sender_type: sender.type ?? 'user' },
          ...overrides
        }
      ]
    }
  })
})

describe('Lark quoted-reply attachments', () => {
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

  async function boot() {
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_lark_attach_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    )
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [{ id: 'ou_member_kai', name: 'Kai', source: 'lark', workspaceId: APP }]
    })
    // The same app can be rebound to this bot, whose members differ.
    const relay = makeTestBot({
      id: 'bot-relay',
      name: 'Relay',
      members: [{ id: 'ou_stranger_eve', name: 'Eve', source: 'lark', workspaceId: APP }]
    })
    const deliveries: { text: string; images?: readonly string[] }[] = []
    const record = (text: string, images?: readonly string[]) => {
      deliveries.push({ text, images })
      return { outcome: 'accepted' as const }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _host: unknown,
        key: unknown,
        _id: string,
        input: { prompt: string; images?: readonly string[] }
      ) => ({ conversation: key, initial: record(input.prompt, input.images) }),
      send: async (
        _host: unknown,
        _key: unknown,
        _id: string,
        msg: { text: string; images?: readonly string[] }
      ) => record(msg.text, msg.images)
    } as unknown as ExternalConversationSeam
    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat host is unused once the store exists.
      host: () => ({ chat: undefined }) as never,
      getBots: () => [bot, relay],
      isEnabled: () => true
    })
    const svc = service
    const credential = {
      appId: APP,
      appSecret: 'sec_lark_attach_1',
      region: 'feishu' as const,
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin'
    }
    await svc.credentialStore.saveApp({ ...credential, botId: bot.id })
    const rebind = async (botId: string) => {
      await svc.disconnectApp(APP, { deleteCredentials: true })
      await svc.connectApp(await svc.credentialStore.saveApp({ ...credential, botId }))
    }
    await service.start()
    await server.waitForClient(APP)
    const srv = server
    const push = (message: Record<string, unknown>, sender = 'ou_owner_lin') =>
      srv.pushEvent(APP, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: sender }, sender_type: 'user' },
        message: { message_type: 'text', ...message }
      })
    const reads = (lookups: boolean) =>
      srv.resourceRequests.filter((r) => !r.fileKey === lookups).map((r) => r.messageId)
    const notices = (messageId: string) =>
      srv.ops.filter((op) => op.kind === 'reply' && op.targetId === messageId)
    return { srv, bot, deliveries, push, notices, reads, rebind }
  }

  it('reads a DM quote of your own file, skips a DM thread root, and refuses a bot file', async () => {
    const { srv, deliveries, push, notices, reads } = await boot()
    srv.addResource('om_mine', '', fileMessage('om_mine', 'oc_dm_lin', { id: 'ou_owner_lin' }))
    srv.addResource('om_mine', 'file_om_mine', { bytes: NOTES })

    await push({
      message_id: 'om_ask',
      chat_id: 'oc_dm_lin',
      chat_type: 'p2p',
      parent_id: 'om_mine',
      content: JSON.stringify({ text: 'Summarize this' })
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.text).toMatch(
      /^Summarize this\n\n\[quoted file: notes\.txt \(application\/octet-stream, 22 bytes\), saved at [^\]]+\]$/
    )
    expect(reads(false)).toEqual(['om_mine'])

    // Feishu names the DM thread root as the parent of every follow-up.
    await push({
      message_id: 'om_follow',
      chat_id: 'oc_dm_lin',
      chat_type: 'p2p',
      root_id: 'om_mine',
      parent_id: 'om_mine',
      thread_id: 'omt_dm',
      content: JSON.stringify({ text: 'And the next step?' })
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(deliveries[1]!.text).toBe('And the next step?')
    expect(reads(true)).toEqual(['om_mine'])

    srv.addResource('om_bot', '', fileMessage('om_bot', 'oc_dm_lin', { id: 'cli_x', type: 'app' }))
    await push({
      message_id: 'om_ask_bot',
      chat_id: 'oc_dm_lin',
      chat_type: 'p2p',
      parent_id: 'om_bot',
      content: JSON.stringify({ text: 'Read it' })
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]!.text).toBe('Read it')
    expect(notices('om_ask_bot')[0]!.content).toContain('quoted files sent by a bot')

    // Someone else's file, another chat's message, and a recalled file are never downloaded.
    const refused = [
      ['om_kai_dm', { id: 'ou_member_kai' }, {}, 'Only attachments you sent'],
      ['om_far', { id: 'ou_owner_lin' }, { chat_id: 'oc_other' }, 'Could not verify'],
      ['om_gone', { id: 'ou_owner_lin' }, { deleted: true }, 'quoted attachment is unavailable']
    ] as const
    for (const [parentId, sender, overrides, notice] of refused) {
      srv.addResource(parentId, '', fileMessage(parentId, 'oc_dm_lin', sender, overrides))
      srv.addResource(parentId, `file_${parentId}`, { bytes: NOTES })
      const count = deliveries.length
      await push({
        message_id: `ask_${parentId}`,
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        parent_id: parentId,
        content: JSON.stringify({ text: 'Read it' })
      })
      await vi.waitFor(() => expect(deliveries).toHaveLength(count + 1))
      expect(deliveries.at(-1)!.text).toBe('Read it')
      expect(notices(`ask_${parentId}`)[0]!.content).toContain(notice)
    }
    expect(reads(false)).toEqual(['om_mine'])
  })

  it('drops a group quote whose author cannot ask, before download and again before sending', async () => {
    const { srv, bot, deliveries, push, notices, reads } = await boot()
    srv.addResource('om_eve', '', fileMessage('om_eve', 'oc_grp', { id: 'ou_stranger_eve' }))
    const image = { msg_type: 'image', body: { content: JSON.stringify({ image_key: 'img_kai' }) } }
    srv.addResource('om_kai', '', fileMessage('om_kai', 'oc_grp', { id: 'ou_member_kai' }, image))
    srv.addResource('om_kai', 'img_kai', { bytes: PNG, contentType: 'image/png' })
    const group = { chat_id: 'oc_grp', chat_type: 'group', mentions: BOT_MENTION }

    // A bare mention whose quote is refused leaves nothing to ask: notice only, no thread or turn.
    await push({
      ...group,
      message_id: 'om_bare',
      parent_id: 'om_eve',
      content: JSON.stringify({ text: '@_user_1' })
    })
    await vi.waitFor(() => expect(notices('om_bare')).toHaveLength(1))
    expect(notices('om_bare')[0]!.content).toContain(QUOTED_AUTHOR_DENIED)

    await push({
      ...group,
      message_id: 'om_ask_eve',
      parent_id: 'om_eve',
      content: JSON.stringify({ text: '@_user_1 read this' })
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.text).toBe('read this')
    expect(srv.ops.filter((op) => op.targetId === 'om_bare')).toHaveLength(1)
    expect(notices('om_ask_eve').some((op) => op.content?.includes(QUOTED_AUTHOR_DENIED))).toBe(
      true
    )
    expect(reads(false)).toHaveLength(0)

    // Kai loses access while the thread and status card are posted, after the download.
    const reply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(function (
      this: LarkRestClient,
      input
    ) {
      if (input.replyInThread && input.messageId === 'om_ask_kai') {
        bot.members = []
      }
      return reply.call(this, input)
    })
    await push({
      ...group,
      message_id: 'om_ask_kai',
      parent_id: 'om_kai',
      content: JSON.stringify({ text: '@_user_1 read this too' })
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    expect(reads(false)).toEqual(['om_kai'])
    expect(deliveries[1]).toEqual({ text: 'read this too', images: undefined })
    await vi.waitFor(() =>
      expect(notices('om_ask_kai').some((op) => op.content?.includes(QUOTED_AUTHOR_DENIED))).toBe(
        true
      )
    )
  })

  it('judges a quoted author by the bot the turn goes to when the app is rebound mid-lookup', async () => {
    const { srv, deliveries, push, notices, reads, rebind } = await boot()
    srv.addResource('om_eve', '', fileMessage('om_eve', 'oc_grp', { id: 'ou_stranger_eve' }))
    srv.addResource('om_eve', 'file_om_eve', { bytes: NOTES })
    // Eve can ask only the bot the app is rebound to while the turn for Scout looks her file up.
    const get = LarkRestClient.prototype.authedGet
    const acked = Promise.withResolvers<void>()
    vi.spyOn(LarkRestClient.prototype, 'authedGet').mockImplementation(async function (
      this: LarkRestClient,
      path,
      signal
    ) {
      if (path.includes('om_eve')) {
        // Let the socket ACK the event before the rebind closes it.
        await acked.promise
        await rebind('bot-relay')
      }
      return get.call(this, path, signal)
    })
    await push({
      chat_id: 'oc_grp',
      chat_type: 'group',
      mentions: BOT_MENTION,
      message_id: 'om_ask_rebind',
      parent_id: 'om_eve',
      content: JSON.stringify({ text: '@_user_1 read this' })
    })
    acked.resolve()
    await vi.waitFor(() =>
      expect(
        notices('om_ask_rebind').some((op) => op.content?.includes(QUOTED_AUTHOR_DENIED))
      ).toBe(true)
    )
    expect(reads(false)).toHaveLength(0)
    expect(deliveries.every((d) => !d.text.includes('[quoted'))).toBe(true)
  })

  it('hands its card to the running DM turn when a quote-only follow-up is refused', async () => {
    const { srv, bot, deliveries, push } = await boot()
    const image = { msg_type: 'image', body: { content: JSON.stringify({ image_key: 'img_k' }) } }
    srv.addResource(
      'om_pic',
      '',
      fileMessage('om_pic', 'oc_dm_kai', { id: 'ou_member_kai' }, image)
    )
    srv.addResource('om_pic', 'img_k', { bytes: PNG, contentType: 'image/png' })
    const dm = { chat_id: 'oc_dm_kai', chat_type: 'p2p' }
    await push(
      { ...dm, message_id: 'om_run', content: JSON.stringify({ text: 'Start' }) },
      'ou_member_kai'
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    // Kai loses access while the follow-up's card is posted, which recalls the running card.
    const send = LarkRestClient.prototype.sendMessage
    vi.spyOn(LarkRestClient.prototype, 'sendMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      const posted = await send.call(this, input)
      if (deliveries.length === 1 && srv.ops.filter((op) => op.kind === 'send').length === 2) {
        bot.members = []
      }
      return posted
    })
    await push(
      { ...dm, message_id: 'om_more', parent_id: 'om_pic', content: JSON.stringify({ text: '' }) },
      'ou_member_kai'
    )
    const cards = () => service!.stateStore.listPendingStatusCards(APP, `${APP}:oc_dm_kai`)
    await vi.waitFor(() => expect(srv.ops.some((op) => op.kind === 'delete')).toBe(true))
    await vi.waitFor(() => expect(cards()).toHaveLength(1))
    const sent = srv.ops.filter((op) => op.kind === 'send').map((op) => op.messageId)
    const deleted = srv.ops.filter((op) => op.kind === 'delete').map((op) => op.messageId)
    expect(deliveries).toHaveLength(1)
    expect(deleted).toEqual([sent[0]])
    expect(cards()[0]).toMatchObject({ messageId: sent[1], deliveryIds: ['om_run'] })
  })

  it('keeps time for the message image when the quote lookup is rate limited', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => timeout(ms === 20_000 ? 200 : ms))
    const { srv, deliveries, notices, reads } = await boot()
    srv.addResource('om_slow', '', {
      status: 429,
      headers: { 'x-ogw-ratelimit-reset': '30' },
      bytes: json({ code: 99991400, msg: 'rate limited' })
    })
    srv.addResource('om_shot', 'img_shot', { bytes: PNG, contentType: 'image/png' })
    await srv.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_shot',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        parent_id: 'om_slow',
        message_type: 'image',
        content: JSON.stringify({ image_key: 'img_shot' })
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1), { timeout: 3_000 })
    expect(reads(true)).toEqual(['om_slow'])
    expect(deliveries[0]!.images).toHaveLength(1)
    expect(deliveries[0]!.text).toMatch(/^\[image: image\.png \(image\/png, 40 bytes\), saved at /)
    expect(notices('om_shot')).toHaveLength(0)
  })
})
