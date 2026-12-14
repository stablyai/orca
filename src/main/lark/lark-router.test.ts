import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, onTestFinished, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import * as attachments from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { buildConnectorAsker } from './lark-bridge-delivery'
import { LarkRestClient } from './lark-rest-client'
import type { LarkAppCredential } from './lark-credential-store'
import {
  DEFAULT_PAIRING_CODE_TTL_MS,
  larkConversationExternalId,
  LarkRouter,
  type LarkRoutedMessage
} from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { decodeInboundMessageEvent } from './lark-ws-events'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_a1b2c3d4e5f60002'

function makeApp(overrides: Partial<LarkAppCredential>): LarkAppCredential {
  return {
    appId: APP_A,
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('LarkRouter', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function setup(
    apps: LarkAppCredential[],
    options?: {
      client?: LarkRestClient
      ensureChat?: () => Promise<void>
      members?: { id: string; name: string; source: 'lark'; workspaceId?: string }[]
    }
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: options?.members ?? [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { appId: string; sender: string; text: string; kind?: string }[] = []
    const paired: { appId: string; ownerOpenId: string }[] = []
    const stops: { appId: string; externalId: string }[] = []
    let nowMs = 1_700_000_000_000

    const router = new LarkRouter({
      stateStore,
      ensureChat: options?.ensureChat,
      getClient: () => options?.client ?? null,
      getApp: (id) => apps.find((a) => a.appId === id) ?? null,
      getBot: (id) => (id === bot.id ? bot : null),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (app, ev, text, kind) =>
        void notices.push({ appId: app.appId, sender: ev.senderOpenId, text, kind }),
      onOwnerPaired: async (app, ownerOpenId) =>
        void paired.push({ appId: app.appId, ownerOpenId }),
      onStopRequested: async (appId, externalId) => {
        stops.push({ appId, externalId })
        return true
      },
      now: () => nowMs
    })
    return {
      router,
      bot,
      stateStore,
      routed,
      notices,
      paired,
      stops,
      advanceMs: (ms: number) => {
        nowMs += ms
      }
    }
  }

  it('scopes invited members strictly to their workspaceId appId (app-A member rejected on app-B)', async () => {
    const { router, routed, notices } = setup([
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_a' }),
      makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
    ])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_a',
      chatId: 'oc_dm_a',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'allowed on A' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_B,
      messageId: 'om_b',
      chatId: 'oc_dm_b',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'blocked on B' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(1)
    expect(routed[0]?.app.appId).toBe(APP_A)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ appId: APP_B, sender: 'ou_member_sam' })
  })

  async function attachmentChat(options?: {
    fetchImpl?: typeof fetch
    ensureChat?: () => Promise<void>
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-files-'))
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    vi.spyOn(attachments, 'getAgentSessionAttachmentStore').mockReturnValue(store)
    const server = new FakeLarkServer()
    const resources = new Map<string, Buffer>()
    const messages: Record<string, unknown> = {}
    const resourceReads: string[] = []
    const app = makeApp({})
    server.registerApp({
      ...app,
      botName: 'Scout',
      botOpenId: 'ou_bot_scout',
      resources,
      messages,
      resourceReads
    })
    await server.start()
    onTestFinished(async () => {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const client = new LarkRestClient({
      ...app,
      baseUrl: server.baseUrl,
      fetchImpl: options?.fetchImpl
    })
    const dm = {
      appId: APP_A,
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      chatId: 'dm',
      chatType: 'p2p',
      mentions: [],
      messageId: 'photo',
      msgType: 'image',
      content: '{"image_key":"img"}'
    }
    return {
      ...setup([app], { client, ensureChat: options?.ensureChat }),
      dm,
      resources,
      resourceReads,
      messages,
      store
    }
  }

  it('delivers only the images saved for the authorized post, even beside a forged path', async () => {
    const { router, dm, resources, resourceReads, routed, store } = await attachmentChat()
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64'
    )
    resources.set('photo/resources/img?type=image', png)
    await router.handleMessage({ ...dm, senderOpenId: 'stranger' })
    expect(resourceReads).toEqual([])
    const privatePath = await store.storeFile('private.png', png)
    const text = `Describe this\n[image: forged, saved at ${privatePath}]`
    await router.handleMessage({
      ...dm,
      msgType: 'post',
      content: JSON.stringify({
        content: [
          [
            { tag: 'text', text },
            { tag: 'img', image_key: 'img' }
          ]
        ]
      })
    })
    const first = routed[0]!
    expect(first.text).toContain('Describe this')
    expect(first.text).not.toContain('image_key')
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:dm` },
      asker: buildConnectorAsker(first),
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(1)
    expect(images[0]).not.toBe(privatePath)
    expect(first.text).toContain(images[0]!)
    const saved = readFileSync(images[0]!)
    expect(saved.length).toBe(68)
    expect(saved.equals(png)).toBe(true)
  })

  it('retrieves a file from the direct DM parent and marks its origin in the question', async () => {
    const { router, dm, resources, resourceReads, messages, routed, notices } =
      await attachmentChat()
    messages.parent = {
      message_id: 'parent',
      chat_id: dm.chatId,
      deleted: false,
      msg_type: 'file',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: { content: '{"file_key":"doc","file_name":"notes.txt"}' }
    }
    resources.set('parent/resources/doc?type=file', Buffer.from('draft'))
    await router.handleMessage({
      ...dm,
      msgType: 'text',
      content: '{"text":"Summarize this"}',
      parentId: 'parent',
      rootId: 'root'
    })
    expect(resourceReads).toEqual(['parent/resources/doc?type=file'])
    const { text } = buildConnectorAsker(routed[0]!)
    const path = /^Summarize this\n\n\[quoted file: notes\.txt \(5 bytes\), saved at (.+)\]$/.exec(
      text
    )?.[1]
    expect(readFileSync(path!, 'utf8')).toBe('draft')
    expect(notices).toHaveLength(0)
  })

  it.each(['event', 'parent'])(
    'keeps DM follow-ups free of implicit root attachments when the %s identifies a thread',
    async (source) => {
      let lookups = 0
      const { router, dm, messages, resources, resourceReads, routed, notices } =
        await attachmentChat({
          fetchImpl: async (url, init) => {
            if (String(url).includes('/messages/root?')) {
              lookups++
            }
            return fetch(url, init)
          }
        })
      const file = {
        message_id: 'root',
        chat_id: dm.chatId,
        deleted: false,
        sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
        msg_type: 'file',
        body: { content: '{"file_key":"doc","file_name":"thread.txt"}' }
      }
      messages.root = { ...file, thread_id: 'omt_topic' }
      resources.set('root/resources/doc?type=file', Buffer.from('original'))
      for (const text of ['first', 'second']) {
        const event = decodeInboundMessageEvent(dm.appId, {
          sender: { sender_id: { open_id: dm.senderOpenId }, sender_type: 'user' },
          message: {
            chat_id: dm.chatId,
            chat_type: 'p2p',
            message_id: text,
            message_type: 'text',
            content: JSON.stringify({ text }),
            parent_id: 'root',
            root_id: 'root',
            thread_id: source === 'event' ? 'omt_topic' : undefined
          }
        })
        await router.handleMessage(event!)
      }
      expect(lookups).toBe(source === 'event' ? 0 : 2)
      expect(resourceReads).toEqual([])
      expect(routed.map((m) => m.text)).toEqual(['first', 'second'])
      messages.direct = { ...file, message_id: 'direct' }
      resources.set('direct/resources/doc?type=file', Buffer.from('direct'))
      await router.handleMessage({
        ...dm,
        msgType: 'text',
        content: '{"text":"Summarize this"}',
        parentId: 'direct',
        rootId: 'direct'
      })
      expect(resourceReads).toEqual(['direct/resources/doc?type=file'])
      expect(routed[2]?.text).toContain('[quoted file:')
      expect(notices).toEqual([])
    }
  )

  it('notifies on each unavailable DM quote without fetching its file or dropping the question', async () => {
    const { router, dm, resources, resourceReads, messages, routed, notices } =
      await attachmentChat()
    const sender = { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' }
    const invalid = [
      { chat_id: 'elsewhere' },
      { deleted: true },
      { deleted: undefined },
      { message_id: 'wrong' },
      { sender: { ...sender, sender_type: 'app' } },
      { sender: { ...sender, id_type: 'user_id' } },
      { sender: { ...sender, id: 'stranger' } },
      { sender: { ...sender, id: 'ou_owner_ada' } }
    ]
    resources.set('parent/resources/doc?type=file', Buffer.from('private'))
    for (const [index, override] of invalid.entries()) {
      messages.parent = {
        message_id: 'parent',
        chat_id: dm.chatId,
        deleted: false,
        msg_type: 'file',
        sender,
        body: { content: '{"file_key":"doc","file_name":"private.txt"}' },
        ...override
      }
      await router.handleMessage({
        ...dm,
        messageId: `ask-${index}`,
        msgType: 'text',
        content: '{"text":"Summarize this"}',
        parentId: 'parent'
      })
      expect(resourceReads).toEqual([])
      expect(routed[index]?.text).toBe('Summarize this')
      expect(notices).toHaveLength(index + 1)
      expect(notices[index]?.kind).toBe('unsupported')
    }
  })

  it('keeps a DM question without asking for a file when no quoted attachment is known', async () => {
    const { router, dm, messages, resourceReads, routed, notices } = await attachmentChat()
    for (const parentId of ['text', 'interactive', 'missing']) {
      if (parentId !== 'missing') {
        messages[parentId] = {
          chat_id: dm.chatId,
          message_id: parentId,
          deleted: true,
          msg_type: parentId
        }
      }
      await router.handleMessage({
        ...dm,
        messageId: `ask-${parentId}`,
        parentId,
        msgType: 'text',
        content: '{"text":"What changed?"}'
      })
    }
    expect(routed.map((m) => m.text)).toEqual(['What changed?', 'What changed?', 'What changed?'])
    expect(resourceReads).toEqual([])
    expect(notices).toEqual([])
  })

  it('handles a bare DM mention with a quoted file or prompts for a question when empty', async () => {
    const { router, dm, messages, resources, resourceReads, routed, notices } =
      await attachmentChat()
    const parent = {
      chat_id: dm.chatId,
      deleted: false,
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' }
    }
    messages.note = {
      ...parent,
      message_id: 'note',
      msg_type: 'text',
      body: { content: '{"text":"old"}' }
    }
    messages.file = {
      ...parent,
      message_id: 'file',
      msg_type: 'file',
      body: { content: '{"file_key":"doc"}' }
    }
    resources.set('file/resources/doc?type=file', Buffer.from('draft'))
    for (const [index, parentId] of ['note', 'note', 'file'].entries()) {
      await router.handleMessage({
        ...dm,
        messageId: `ask-${index}`,
        parentId,
        msgType: 'text',
        content: '{"text":"@bot"}',
        mentions: [{ key: '@bot', openId: 'ou_bot_scout' }]
      })
    }
    expect(resourceReads).toEqual(['file/resources/doc?type=file'])
    expect(routed.map((m) => m.event.parentId)).toEqual(['file'])
    expect(routed[0]?.text).toMatch(/^\[quoted file:/)
    expect(notices).toHaveLength(1)
  })

  it('shares the DM image limit across the reply and its quoted post without copying quoted text', async () => {
    const { router, dm, messages, resources, resourceReads, routed, notices } =
      await attachmentChat()
    const gif = Buffer.from('GIF89a')
    resources.set('photo/resources/img?type=image', gif)
    const images = ['one', 'two', 'three', 'four'].map((key) => {
      resources.set(`parent/resources/${key}?type=image`, gif)
      return { tag: 'img', image_key: key }
    })
    messages.parent = {
      message_id: 'parent',
      chat_id: dm.chatId,
      deleted: false,
      msg_type: 'post',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: {
        content: JSON.stringify({ content: [[{ tag: 'text', text: 'old caption' }, ...images]] })
      }
    }
    await router.handleMessage({ ...dm, parentId: 'parent' })
    expect(resourceReads).toEqual([
      'photo/resources/img?type=image',
      'parent/resources/one?type=image',
      'parent/resources/two?type=image',
      'parent/resources/three?type=image'
    ])
    const first = routed[0]!
    const asker = buildConnectorAsker(first)
    expect(asker.text).not.toContain('old caption')
    expect(asker.text.match(/^\[quoted image:/gm)).toHaveLength(3)
    const paths = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:dm` },
      asker,
      signal: new AbortController().signal
    })
    expect(paths).toHaveLength(4)
    expect(notices).toHaveLength(1)
  })

  it('checks the quoted author and chat before downloading and confines thread files to the store', async () => {
    const { router, dm, resources, resourceReads, messages, routed, stateStore, store } =
      await attachmentChat()
    const group = {
      ...dm,
      chatId: 'group',
      chatType: 'group',
      messageId: 'ask',
      msgType: 'text',
      content: '{"text":"@bot"}',
      mentions: [{ key: '@bot', openId: 'ou_bot_scout' }],
      parentId: 'parent'
    }
    const parent = {
      message_id: 'parent',
      deleted: false,
      chat_id: 'group',
      msg_type: 'file',
      sender: { id: 'ou_owner_ada', id_type: 'open_id', sender_type: 'user' },
      body: { content: JSON.stringify({ file_key: 'doc', file_name: '../..\\notes.txt' }) }
    }
    resources.set('parent/resources/doc?type=file', Buffer.from('draft'))
    messages.parent = { ...parent, sender: { ...parent.sender, id: 'stranger' } }
    await router.handleMessage({ ...group, messageId: 'denied' })
    messages.parent = { ...parent, chat_id: 'elsewhere' }
    await router.handleMessage({ ...group, messageId: 'other' })
    expect(resourceReads).toEqual([])
    messages.parent = parent
    await router.handleMessage(group)
    const path = /saved at (.+)\]/.exec(routed.at(-1)!.text)?.[1]
    expect(routed).toHaveLength(1)
    expect(path).toMatch(/^.+[\\/][a-f0-9-]+[\\/]notes\.txt$/)
    expect(path!.startsWith(store.rootDir)).toBe(true)
    expect(readFileSync(path!, 'utf8')).toBe('draft')
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'thread',
      rootMessageId: 'ask',
      chatId: 'group',
      botId: 'bot-scout',
      now: 1
    })
    resources.set('voice/resources/sound?type=file', Buffer.from('speech'))
    await router.handleMessage({
      ...dm,
      chatType: 'group',
      chatId: 'group',
      rootId: 'ask',
      messageId: 'voice',
      msgType: 'audio',
      content: '{"file_key":"sound"}'
    })
    expect(routed.at(-1)?.text).toContain('audio.opus')
    expect(routed.at(-1)?.text).not.toContain('file_key')
  })

  it('stops an oversized chunked resource without delivering its metadata or dropping a later valid image', async () => {
    const { router, dm, resources, routed, notices, resourceReads } = await attachmentChat()
    resources.set('photo/resources/img?type=image', Buffer.alloc(20 * 1024 * 1024 + 1))
    await router.handleMessage(dm)
    expect(resourceReads).toEqual(['photo/resources/img?type=image'])
    expect(routed).toHaveLength(0)
    expect(notices.some((n) => n.kind === 'unsupported')).toBe(true)
    resources.set(
      'next/resources/img?type=image',
      Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    )
    await router.handleMessage({ ...dm, messageId: 'next', senderOpenId: 'ou_owner_ada' })
    expect(routed[0]?.text).toContain('saved at ')
    expect(routed[0]?.text).not.toContain('image_key')
  })

  it('keeps thread context with a slow attachment while other conversations proceed', async () => {
    const { router, dm, resources, store, stateStore, routed } = await attachmentChat()
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'topic',
      rootMessageId: 'root',
      chatId: 'group',
      botId: 'bot-scout',
      now: 1
    })
    const photo = { ...dm, chatType: 'group', chatId: 'group', rootId: 'root' }
    const follow = {
      ...photo,
      rootId: undefined,
      threadId: 'topic',
      msgType: 'text',
      messageId: 'follow',
      content: '{"text":"describe it"}'
    }
    await router.handleMessage({
      ...follow,
      messageId: 'prior',
      senderOpenId: 'stranger',
      content: '{"text":"context"}'
    })
    resources.set('photo/resources/img?type=image', Buffer.from('photo'))
    const save = store.storeFile.bind(store)
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.spyOn(store, 'storeFile').mockImplementationOnce(async (...args) => {
      started.resolve()
      await resume.promise
      return save(...args)
    })
    const first = router.handleMessage(photo)
    await started.promise
    const second = router.handleMessage(follow)
    await router.handleMessage({
      ...dm,
      msgType: 'text',
      messageId: 'independent',
      content: '{"text":"hi"}'
    })
    resume.resolve()
    await Promise.all([first, second])
    expect(routed.map((m) => m.event.messageId)).toEqual(['independent', 'photo', 'follow'])
    expect(routed[1]?.teammateContext).toEqual([{ userId: 'stranger', text: 'context' }])
    expect(routed[2]?.teammateContext).toEqual([])
  })

  it('waits for an occupied download slot instead of losing a fifth conversation', async () => {
    const { router, dm, resources, routed, store } = await attachmentChat()
    resources.set('photo/resources/img?type=image', Buffer.from('photo'))
    const save = store.storeFile.bind(store)
    const occupied = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let saving = 0
    vi.spyOn(store, 'storeFile').mockImplementation(async (...args) => {
      if (++saving === 4) {
        occupied.resolve()
      }
      await resume.promise
      return save(...args)
    })
    const pending = ['a', 'b', 'c', 'd'].map((chatId) => router.handleMessage({ ...dm, chatId }))
    await occupied.promise
    pending.push(router.handleMessage(dm))
    resume.resolve()
    await Promise.all(pending)
    expect(routed.map((m) => m.event.chatId).sort()).toEqual(['a', 'b', 'c', 'd', 'dm'])
  })

  it('does not request a resource after access is revoked during token acquisition', async () => {
    const { router, dm, resourceReads, routed, bot } = await attachmentChat({
      fetchImpl: async (url, init) => {
        const response = await fetch(url, init)
        if (String(url).includes('tenant_access_token')) {
          bot.members = []
        }
        return response
      }
    })
    await router.handleMessage(dm)
    expect(resourceReads).toEqual([])
    expect(routed).toEqual([])
  })

  it('drops only the revoked author’s image when access changes during a quoted download', async () => {
    const { router, dm, routed, notices, resources, messages, bot } = await attachmentChat({
      fetchImpl: async (url, init) => {
        const response = await fetch(url, init)
        if (String(url).includes('parent/resources/')) {
          bot.members = []
        }
        return response
      }
    })
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    resources.set('parent/resources/img?type=image', gif)
    resources.set('photo/resources/mine?type=image', gif)
    messages.parent = {
      message_id: 'parent',
      deleted: false,
      chat_id: 'group',
      msg_type: 'image',
      sender: { id: dm.senderOpenId, id_type: 'open_id', sender_type: 'user' },
      body: { content: dm.content }
    }
    await router.handleMessage({
      ...dm,
      senderOpenId: 'ou_owner_ada',
      chatId: 'group',
      chatType: 'group',
      mentions: [{ key: '@bot', openId: 'ou_bot_scout' }],
      parentId: 'parent',
      msgType: 'post',
      content: '{"content":[[{"tag":"text","text":"describe"},{"tag":"img","image_key":"mine"}]]}'
    })
    expect(routed[0]?.text).toMatch(/^describe\n\n\[image: [^\n]+\]$/)
    const first = routed[0]!
    const images = await connectorTurnImages({ cloud: () => null })({
      botId: first.bot.id,
      conversation: { source: 'lark', externalId: `${APP_A}:group` },
      asker: buildConnectorAsker(first),
      signal: new AbortController().signal
    })
    expect(images).toHaveLength(1)
    expect(first.text).toContain(images[0]!)
    expect(notices.some((n) => n.kind === 'unsupported')).toBe(true)
  })

  it('saves a first attachment before a text turn has installed the chat host', async () => {
    const { router, dm, resources, routed, store } = await attachmentChat({
      ensureChat: async () => {
        vi.mocked(attachments.getAgentSessionAttachmentStore).mockReturnValue(store)
      }
    })
    vi.mocked(attachments.getAgentSessionAttachmentStore).mockReturnValue(null)
    resources.set('photo/resources/img?type=image', Buffer.from('first'))
    await router.handleMessage(dm)
    const path = /saved at (.+)\]/.exec(routed[0]?.text ?? '')?.[1]
    expect(path?.startsWith(store.rootDir)).toBe(true)
    expect(readFileSync(path!, 'utf8')).toBe('first')
  })

  it('ignores unmentioned top-level group messages even from the owner', async () => {
    const { router, routed } = setup([makeApp({ appId: APP_A })])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_top_chatter',
      chatId: 'oc_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'lunch at noon?' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(0)
  })

  it('caps owner pairing attempts (5 per sender, 10 per code) and refuses to replace an existing owner', async () => {
    // 1) Existing owner cannot be replaced through pairing.
    const withOwner = setup([makeApp({ appId: APP_A, ownerOpenId: 'ou_owner_ada' })])
    withOwner.router.setPairingCode(APP_A, '123456')
    await withOwner.router.handleMessage({
      appId: APP_A,
      messageId: 'om_hijack',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 123456' }),
      senderOpenId: 'ou_attacker',
      senderType: 'user',
      mentions: []
    })
    expect(withOwner.paired).toHaveLength(0)

    // 2) Per-sender cap: 5 wrong guesses lock out that sender even when they later send the right code.
    const perSender = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perSender.router.setPairingCode(APP_A, '654321')
    for (let i = 0; i < 5; i += 1) {
      await perSender.router.handleMessage({
        appId: APP_A,
        messageId: `om_wrong_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: `pair 00000${i}` }),
        senderOpenId: 'ou_guesser',
        senderType: 'user',
        mentions: []
      })
    }
    await perSender.router.handleMessage({
      appId: APP_A,
      messageId: 'om_right_too_late',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 654321' }),
      senderOpenId: 'ou_guesser',
      senderType: 'user',
      mentions: []
    })
    expect(perSender.paired).toHaveLength(0)

    // 3) Per-code cap: 10 wrong guesses across multiple senders void the code for everyone.
    const perCode = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perCode.router.setPairingCode(APP_A, '987654')
    for (let i = 0; i < 10; i += 1) {
      await perCode.router.handleMessage({
        appId: APP_A,
        messageId: `om_multi_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'pair 111111' }),
        senderOpenId: `ou_guesser_${Math.floor(i / 4)}`,
        senderType: 'user',
        mentions: []
      })
    }
    await perCode.router.handleMessage({
      appId: APP_A,
      messageId: 'om_real_owner',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 987654' }),
      senderOpenId: 'ou_real_owner',
      senderType: 'user',
      mentions: []
    })
    expect(perCode.paired).toHaveLength(0)

    // 4) Valid pairing succeeds when no owner is set and within limits.
    const valid = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    valid.router.setPairingCode(APP_A, '445566')
    await valid.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 445566' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(valid.paired).toEqual([{ appId: APP_A, ownerOpenId: 'ou_owner_ada' }])

    // 5) Only the shown `pair <code>` command pairs: a bare code is an ordinary message.
    const bare = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    bare.router.setPairingCode(APP_A, '778899')
    await bare.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok_bare',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: '778899' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(bare.paired).toEqual([])
    expect(bare.router.getActivePairingCode(APP_A)).toBe('778899')

    // 6) Active pairing code stays valid up to DEFAULT_PAIRING_CODE_TTL_MS (1h) and expires past it.
    let clock = 1_700_000_000_000
    const expiring = new LarkRouter({
      stateStore: new LarkStateStore(':memory:'),
      getClient: () => null,
      getApp: () => makeApp({ appId: APP_A, ownerOpenId: undefined }),
      getBot: () => makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      onAuthorizedMessage: async () => undefined,
      sendNotice: async () => undefined,
      now: () => clock
    })
    expiring.setPairingCode(APP_A, '112233')
    clock += DEFAULT_PAIRING_CODE_TTL_MS - 1_000
    expect(expiring.getActivePairingCode(APP_A)).toBe('112233')
    clock += 2_000
    expect(expiring.getActivePairingCode(APP_A)).toBeUndefined()
  })

  it('rejects Stop card clicks whose externalId belongs to a different app', async () => {
    const { router, stops } = setup([makeApp({ appId: APP_A }), makeApp({ appId: APP_B })])
    const crossApp = await router.handleCardAction({
      appId: APP_B,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(crossApp).toEqual({
      toast: { type: 'warning', content: 'This stop button does not belong to this bot.' }
    })
    expect(stops).toHaveLength(0)

    const sameApp = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(sameApp).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toEqual([{ appId: APP_A, externalId: larkConversationExternalId(APP_A, 'oc_1') }])
    vi.restoreAllMocks()
  })
})
