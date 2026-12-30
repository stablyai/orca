import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { NoSuchLocalPlaceError, type LocalActionContext } from '../local-connectors/chat-actions'
import { handleLarkAttach } from './lark-action-attach'
import { LarkApiError } from './lark-http-transport'
import { sendLarkFiles } from './lark-outbound-files'
import { LarkRestClient, type LarkListedMessage } from './lark-rest-client'
import { tellNamesakesApart } from '#shared/bots/access/bot-people-found'
import { invalidateLarkDirectory, listLarkCandidatePeople } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'
import { larkChatActions } from './lark-actions'
import { clearLarkChatMembers } from './lark-chat-members'
import { normalizeLarkEmoji } from './lark-emoji'

const APP_ID = 'cli_test_app'
const BOT_OPEN_ID = 'ou_bot_self'
const CHAT_ID = 'oc_group_1'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with only the Bot fields larkChatActions reads.
const TEST_BOT = {
  id: 'bot-1',
  name: 'Scout',
  larkApps: [{ appId: APP_ID, region: 'lark' as const, tenantName: 'Acme', botName: 'Scout' }]
} as unknown as Bot

function makeFakeRig(overrides: Record<string, unknown> = {}) {
  invalidateLarkDirectory(APP_ID)
  clearLarkChatMembers()
  const stateStore = new LarkStateStore(':memory:')
  stateStore.recordSeenPerson(APP_ID, 'ou_nora', 'Nora')
  stateStore.upsertThread({
    appId: APP_ID,
    threadId: 'omt_woke',
    rootMessageId: 'om_root_woke',
    chatId: CHAT_ID,
    botId: 'bot-1'
  })
  const client = {
    listChats: vi.fn(async () => ({
      items: [{ chatId: CHAT_ID, name: 'Ops Group' }],
      hasMore: false
    })),
    listChatMembers: vi.fn(async () => ({
      items: [{ openId: 'ou_nora', name: 'Nora' }],
      hasMore: false
    })),
    getChat: vi.fn(async () => ({ chatId: CHAT_ID, name: 'Ops Group' })),
    listMessages: vi.fn(
      async (): Promise<{
        items: LarkListedMessage[]
        hasMore: boolean
        pageToken?: string
      }> => ({
        items: [
          {
            messageId: 'om_2',
            chatId: CHAT_ID,
            msgType: 'text',
            createTime: '1700000002000',
            deleted: true,
            senderId: 'ou_nora',
            senderType: 'user',
            bodyContent: JSON.stringify({ text: 'gone' })
          },
          {
            messageId: 'om_1',
            chatId: CHAT_ID,
            msgType: 'text',
            createTime: '1700000001000',
            senderId: 'ou_nora',
            senderType: 'user',
            bodyContent: JSON.stringify({ text: 'Hi @_user_1 check this' }),
            mentions: [{ key: '@_user_1', openId: 'ou_alex', name: 'Alex' }]
          }
        ],
        hasMore: true,
        pageToken: 'tok_next'
      })
    ),
    sendMessage: vi.fn(async (_input?: { msgType?: string }) => ({
      messageId: 'om_sent_1',
      chatId: CHAT_ID
    })),
    replyMessage: vi.fn(async () => ({
      messageId: 'om_reply_1',
      chatId: CHAT_ID,
      threadId: 'omt_new'
    })),
    patchCardMessage: vi.fn(async () => undefined),
    deleteMessage: vi.fn(async () => undefined),
    addReaction: vi.fn(async () => ({ reactionId: 'rx_1' })),
    deleteReaction: vi.fn(async () => undefined),
    uploadFile: vi.fn(async () => ({ fileKey: 'file_k1' })),
    uploadImage: vi.fn(async () => ({ imageKey: 'img_k1' })),
    authedGet: vi.fn(async (path: string): Promise<Record<string, unknown>> => {
      if (path.includes('/reactions')) {
        return {
          data: {
            items: [
              {
                reaction_id: 'rx_own',
                reaction_type: { emoji_type: 'THUMBSUP' },
                operator: { operator_id: APP_ID, operator_type: 'app' }
              }
            ]
          }
        }
      }
      return {
        data: {
          items: [
            {
              message_id: 'om_own',
              chat_id: CHAT_ID,
              msg_type: 'interactive',
              sender: { id: APP_ID, sender_type: 'app' },
              body: { content: '{}' }
            }
          ]
        }
      }
    }),
    authedPost: vi.fn(async () => ({})),
    authedPut: vi.fn(async () => ({})),
    ...overrides
  }
  const host = {
    stateStore,
    getRestClient: (id: string) => (id === APP_ID ? client : null),
    listAppStates: vi.fn(async () => [
      { appId: APP_ID, botOpenId: BOT_OPEN_ID, groupMsgStatus: 'active' }
    ])
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context providing the runtime fields larkChatActions reads.
  const context = {
    bot: TEST_BOT,
    runtime: { parts: { bots: { larkHost: host } } },
    wakingTarget: null,
    readIsFor: async () => ({ kind: 'owner' })
  } as unknown as LocalActionContext
  return { client, host, context, stateStore }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('sendLarkFiles', () => {
  function sendAttachment(getClient: () => LarkRestClient | null, thread = false) {
    const stateStore = new LarkStateStore()
    onTestFinished(() => stateStore.close())
    if (thread) {
      stateStore.upsertThread({
        appId: APP_ID,
        threadId: 'omt_woke',
        rootMessageId: 'om_root',
        latestMessageId: 'om_latest',
        chatId: CHAT_ID,
        botId: 'bot-1'
      })
    }
    return sendLarkFiles({
      stateStore,
      getClient,
      getBotNameForApp: () => 'Scout',
      replyInThreadDisabled: new Set(),
      drainReplies: async () => {},
      externalId: `${APP_ID}:${thread ? 'omt_woke' : CHAT_ID}`,
      replyId: 'reply_1',
      files: [{ path: import.meta.filename, name: 'shot.png', isImage: true }]
    })
  }

  it.each(['disconnect', 'client replacement', 'image rejection then disconnect'])(
    'does not post or retry an attachment after %s',
    async (scenario) => {
      const makeClient = () =>
        new LarkRestClient({ appId: APP_ID, appSecret: 'sec_test', region: 'lark' })
      const client = makeClient()
      let active: LarkRestClient | null = client
      const started = Promise.withResolvers<void>()
      const upload = Promise.withResolvers<{ imageKey: string }>()
      vi.spyOn(client, 'uploadImage').mockImplementation(() => {
        started.resolve()
        return upload.promise
      })
      const fallback = vi.spyOn(client, 'uploadFile').mockResolvedValue({ fileKey: 'file_1' })
      const send = vi
        .spyOn(LarkRestClient.prototype, 'sendMessage')
        .mockResolvedValue({ messageId: 'om_1' })
      const result = sendAttachment(() => active)

      await started.promise
      if (scenario === 'image rejection then disconnect') {
        upload.reject(
          new LarkApiError({
            httpStatus: 400,
            code: 230001,
            apiMessage: 'bad image',
            path: '/open-apis/im/v1/images'
          })
        )
        active = null
      } else {
        active = scenario === 'client replacement' ? makeClient() : null
        upload.resolve({ imageKey: 'img_1' })
      }
      expect(await result).toEqual({ sent: 0, failed: 'unreachable' })
      expect(send).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
    }
  )

  it.each(['upload backoff', 'send backoff', 'token refresh'])(
    'does not retry an attachment after disconnect during %s',
    async (scenario) => {
      let connected = true
      let refreshing = false
      const afterDisconnect: string[] = []
      const client = new LarkRestClient({
        appId: APP_ID,
        appSecret: 'sec_test',
        region: 'lark',
        sleep: async () => {
          connected = false
        },
        fetchImpl: async (url) => {
          const path = new URL(String(url)).pathname
          if (!connected) {
            afterDisconnect.push(path)
            return Response.json({ data: { message_id: 'om_late' } })
          }
          if (path.includes('/auth/')) {
            connected = !refreshing
            return Response.json({ tenant_access_token: 'test' })
          }
          if (path.endsWith('/images') && scenario !== 'upload backoff') {
            return Response.json({ data: { image_key: 'img_1' } })
          }
          if (scenario === 'token refresh') {
            refreshing = true
            return Response.json({ code: 99991663 })
          }
          return Response.json({ code: 99991400 }, { status: 429 })
        }
      })

      const result = await sendAttachment(() => (connected ? client : null))
      expect(connected).toBe(false)
      expect(afterDisconnect).toEqual([])
      expect(result).toEqual({ sent: 0, failed: 'unreachable' })
    }
  )

  it('blocks dispatch during proxy resolution but preserves an in-flight send as unknown', async () => {
    async function disconnectDuring(stage: 'upload proxy' | 'send proxy' | 'in-flight send') {
      let connected = true
      const dispatched: string[] = []
      const client = new LarkRestClient({
        appId: APP_ID,
        appSecret: 'sec_test',
        region: 'lark',
        fetchImpl: async (url, init) => {
          const path = new URL(String(url)).pathname
          if (path.includes('/auth/')) {
            return Response.json({ tenant_access_token: 'test' })
          }
          const upload = path.endsWith('/images')
          if (stage === (upload ? 'upload proxy' : 'send proxy')) {
            await Promise.resolve()
            connected = false
          }
          init?.beforeSend?.()
          dispatched.push(path)
          if (upload) {
            return Response.json({ data: { image_key: 'img_1' } })
          }
          connected = false
          throw new Error('connection lost after submission')
        }
      })
      const result = await sendAttachment(() => (connected ? client : null))
      return { dispatched, result }
    }

    expect.soft(await disconnectDuring('upload proxy')).toEqual({
      dispatched: [],
      result: { sent: 0, failed: 'unreachable' }
    })
    expect.soft(await disconnectDuring('send proxy')).toEqual({
      dispatched: ['/open-apis/im/v1/images'],
      result: { sent: 0, failed: 'unreachable' }
    })
    expect(await disconnectDuring('in-flight send')).toEqual({
      dispatched: ['/open-apis/im/v1/images', '/open-apis/im/v1/messages'],
      result: { sent: 0, failed: 'unknown_outcome' }
    })
  })

  it.each(['plain reply', 'latest message'])(
    'does not fall back to a %s after disconnect',
    async (fallback) => {
      const client = new LarkRestClient({ appId: APP_ID, appSecret: 'sec_test', region: 'lark' })
      let connected = true
      vi.spyOn(client, 'uploadImage').mockResolvedValue({ imageKey: 'img_1' })
      const replies: string[] = []
      vi.spyOn(client, 'replyMessage').mockImplementation(async ({ messageId, replyInThread }) => {
        replies.push(messageId)
        if (!connected) {
          return { messageId: 'om_late' }
        }
        connected = fallback === 'latest message' && !!replyInThread
        throw new LarkApiError({
          httpStatus: 400,
          code: fallback === 'latest message' ? 230011 : 230001,
          apiMessage: 'reply refused',
          path: `/open-apis/im/v1/messages/${messageId}/reply`
        })
      })

      const result = await sendAttachment(() => (connected ? client : null), true)
      expect(replies).toEqual(fallback === 'plain reply' ? ['om_root'] : ['om_root', 'om_root'])
      expect(result).toEqual({ sent: 0, failed: 'unreachable' })
    }
  )
})

describe('Feishu / Lark local actions', () => {
  it('keeps inline and standalone mentions of the reading bot, filling in a missing name', async () => {
    const { context, client } = makeFakeRig()
    const mention = { key: '@_user_1', openId: BOT_OPEN_ID }
    client.listMessages.mockResolvedValueOnce({
      items: [
        {
          messageId: 'om_ping',
          msgType: 'text',
          bodyContent: JSON.stringify({ text: '@_user_1' }),
          mentions: [mention]
        },
        {
          messageId: 'om_ask',
          msgType: 'text',
          bodyContent: JSON.stringify({ text: 'Please ask @_user_1 before release' }),
          mentions: [{ ...mention, name: 'Release Scout' }]
        }
      ],
      hasMore: false
    })

    const read = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: {} },
      context
    )
    expect(read).toMatchObject({
      ok: true,
      result: {
        messages: [{ text: 'Please ask @Release Scout before release' }, { text: '@Scout' }]
      }
    })
  })

  it('says who is in a group results may go to, and refuses one the bot is not in', async () => {
    clearLarkChatMembers(APP_ID)
    const { context } = makeFakeRig({
      authedGet: vi.fn(async () => ({
        data: { users: [{ member_id: 'ou_nora', name: 'Nora' }], has_more: false }
      }))
    })
    const find = (written: string) =>
      larkChatActions.resultPlace(context.runtime, TEST_BOT, written)
    const place = await find('Ops Group')
    expect(place).toMatchObject({
      ref: `lark:${APP_ID}:${CHAT_ID}`,
      label: 'Ops Group (Lark group)'
    })
    expect((await find(`feishu:${CHAT_ID}`)).ref).toBe(place.ref)
    expect(await place.hasPerson({ workspaceId: APP_ID, userId: 'ou_nora' })).toBe(true)
    expect(await place.hasPerson({ workspaceId: APP_ID, userId: 'ou_alex' })).toBe(false)
    // The same id in another app is another person.
    expect(await place.hasPerson({ workspaceId: 'cli_other', userId: 'ou_nora' })).toBe(false)
    await expect(find(`lark:${APP_ID}:oc_private`)).rejects.toThrow(
      "isn't in the Feishu / Lark group"
    )
  })

  it('never takes one of two groups of a name because the other is far down the list', async () => {
    const pages = Array.from({ length: 7 }, (_, page) =>
      Array.from({ length: 100 }, (__, i) => ({
        chatId: `oc_${page}x${i}`,
        name: `G ${page} ${i}`
      }))
    )
    pages[0]![3]!.name = 'Launch'
    pages[6]![3]!.name = 'Launch'
    let last = pages.length
    const listChats = vi.fn(async ({ pageToken }: { pageToken?: string }) => {
      const page = Number(pageToken ?? 0)
      if (page >= last) {
        throw new Error('no answer')
      }
      const hasMore = page + 1 < pages.length
      return { items: pages[page]!, hasMore, ...(hasMore ? { pageToken: String(page + 1) } : {}) }
    })
    const { context } = makeFakeRig({ listChats })
    const find = (written: string) =>
      larkChatActions.resultPlace(context.runtime, TEST_BOT, written)
    await expect(find('Launch')).rejects.toThrow(`lark:${APP_ID}:oc_6x3`)
    expect((await find('feishu:oc_6x9')).ref).toBe(`lark:${APP_ID}:oc_6x9`)
    await expect(find('Lunch')).rejects.toBeInstanceOf(NoSuchLocalPlaceError)
    // Not every group could be listed: that is no "no", and no lone match either.
    last = 3
    for (const written of ['Launch', 'Lunch']) {
      const refused = find(written)
      await expect(refused).rejects.toThrow('ref')
      await expect(refused).rejects.not.toBeInstanceOf(NoSuchLocalPlaceError)
    }
  })

  it.each(['Status [OK](pending', '[OK](https://example.com foo)', '[OK] done'])(
    'refuses to edit a text message to %s',
    async (text) => {
      const { client, context } = makeFakeRig()
      const own = { message_id: 'om_text', chat_id: CHAT_ID, msg_type: 'text' }
      const sender = { id: APP_ID, sender_type: 'app' }
      client.authedGet.mockResolvedValue({ data: { items: [{ ...own, sender }] } })
      const edit = (words: string) =>
        larkChatActions.act(
          { verb: 'edit', ref: `lark:${APP_ID}:${CHAT_ID}::om_text`, args: { text: words } },
          context
        )
      expect(await edit(text)).toMatchObject({ ok: false, refusal: 'unsupported' })
      expect(client.authedPut).not.toHaveBeenCalled()
      expect(await edit('See [the page](https://example.com/a)')).toMatchObject({ ok: true })
    }
  )

  it('sends no empty text message for a local link without words', async () => {
    const { client, context } = makeFakeRig()
    await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}`, args: { text: '[](file:///)' } },
      context
    )
    expect(client.sendMessage.mock.calls.map(([sent]) => sent?.msgType)).toEqual(['interactive'])
  })

  it('never sends a text message with [OK] left over from a file link, which Lark shows as an emoji', async () => {
    const { client, context } = makeFakeRig()
    const text = '<file:///docs/%5BOK%5D>'
    const place = `lark:${APP_ID}:${CHAT_ID}`
    const own = {
      message_id: 'om_text',
      chat_id: CHAT_ID,
      msg_type: 'text',
      sender: { id: APP_ID, sender_type: 'app' },
      body: { content: '{"text":"Packed"}' }
    }
    client.authedGet.mockResolvedValueOnce({ data: { items: [own] } })
    const edited = await larkChatActions.act(
      { verb: 'edit', ref: `${place}::om_text`, args: { text } },
      context
    )
    expect(edited).toMatchObject({ ok: false, refusal: 'unsupported' })
    expect(client.authedPut).not.toHaveBeenCalled()

    const dir = mkdtempSync(join(tmpdir(), 'lark-emoji-'))
    try {
      const filePath = join(dir, 'label.txt')
      writeFileSync(filePath, 'ok')
      await larkChatActions.act({ verb: 'post', ref: place, args: { text } }, context)
      await larkChatActions.act({ verb: 'attach', ref: place, args: { text, filePath } }, context)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    expect(client.sendMessage.mock.calls.map(([sent]) => sent?.msgType)).toEqual([
      'interactive',
      'interactive',
      'file'
    ])
  })

  it('enforces own-message-only on edit and delete and supports emoji add/remove', async () => {
    const { context, client } = makeFakeRig()
    expect(normalizeLarkEmoji('👍')).toBe('THUMBSUP')
    expect(normalizeLarkEmoji(':white_check_mark:')).toBe('DONE')
    expect(normalizeLarkEmoji('OnIt')).toBe('OnIt')

    await larkChatActions.act(
      { verb: 'react', ref: `lark:${APP_ID}:${CHAT_ID}::om_own`, args: { emoji: '👍' } },
      context
    )
    expect(client.addReaction).toHaveBeenCalledWith('om_own', 'THUMBSUP')

    await larkChatActions.act(
      {
        verb: 'react',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_own`,
        args: { emoji: ':thumbsup:', remove: true }
      },
      context
    )
    expect(client.deleteReaction).toHaveBeenCalledWith('om_own', 'rx_own')

    const edited = await larkChatActions.act(
      { verb: 'edit', ref: `lark:${APP_ID}:${CHAT_ID}::om_own`, args: { text: 'updated' } },
      context
    )
    expect(edited).toMatchObject({ ok: true })
    expect(client.patchCardMessage).toHaveBeenCalledOnce()

    const deleted = await larkChatActions.act(
      { verb: 'delete', ref: `lark:${APP_ID}:${CHAT_ID}::om_own`, args: {} },
      context
    )
    expect(deleted).toMatchObject({ ok: true })
    expect(client.deleteMessage).toHaveBeenCalledWith('om_own')

    // Someone else's message is refused.
    const otherRig = makeFakeRig({
      authedGet: vi.fn(async () => ({
        data: {
          items: [
            {
              message_id: 'om_other',
              chat_id: CHAT_ID,
              msg_type: 'text',
              sender: { id: 'ou_nora', sender_type: 'user' }
            }
          ]
        }
      }))
    })
    const editOther = await larkChatActions.act(
      { verb: 'edit', ref: `lark:${APP_ID}:${CHAT_ID}::om_other`, args: { text: 'hijack' } },
      otherRig.context
    )
    expect(editOther).toMatchObject({ ok: false, refusal: 'not_own' })
    const delOther = await larkChatActions.act(
      { verb: 'delete', ref: `lark:${APP_ID}:${CHAT_ID}::om_other`, args: {} },
      otherRig.context
    )
    expect(delOther).toMatchObject({ ok: false, refusal: 'not_own' })
  })

  it.each([
    [
      'the group listing fails',
      async () => {
        throw new Error('listing failed')
      }
    ],
    [
      'the bot is in more groups than are listed',
      async () => ({ items: [], hasMore: true, pageToken: 'more' })
    ]
  ])('never takes a bare name for a person when %s', async (_case, listChats) => {
    const { context, client } = makeFakeRig({ listChats: vi.fn(listChats) })
    const post = (ref: string) =>
      larkChatActions.act({ verb: 'post', ref, args: { text: 'hi team' } }, context)

    const bare = await post('Nora')
    expect(bare).toMatchObject({ ok: false, refusal: 'ambiguous' })
    expect(bare).toMatchObject({ message: expect.stringContaining(`lark:${APP_ID}:user:ou_nora`) })
    expect(client.sendMessage).not.toHaveBeenCalled()

    for (const ref of ['@Nora', 'ou_nora', `lark:${APP_ID}:user:ou_nora`]) {
      expect(await post(ref)).toMatchObject({ ok: true })
    }
    expect(client.sendMessage).toHaveBeenCalledTimes(3)
  })

  it('refuses posting or attaching via user ref into the waking DM using router-recorded sender (no network call), allows other users, and fails closed on unknown DM or failed/empty message lookup', async () => {
    const { context, client, stateStore } = makeFakeRig()
    stateStore.recordSeenPerson(APP_ID, 'ou_nora', 'Nora', 1_700_000_000_000, 'oc_dm_nora')
    const dmContext: LocalActionContext = {
      ...context,
      wakingTarget: {
        key: { source: 'lark', externalId: `${APP_ID}:oc_dm_nora` },
        place: 'Nora',
        turnId: null,
        worktreeId: 'wt-1'
      }
    }
    const dmPost = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:user:ou_nora`, args: { text: 'dup dm' } },
      dmContext
    )
    expect(dmPost).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(client.listChatMembers).not.toHaveBeenCalled()

    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-wake-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'note.txt')
    writeFileSync(filePath, 'hello')
    const dmAttach = await larkChatActions.act(
      { verb: 'attach', ref: `lark:${APP_ID}:user:ou_nora`, args: { filePath } },
      dmContext
    )
    expect(dmAttach).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.uploadFile).not.toHaveBeenCalled()

    // DM to a different user is allowed.
    const otherDm = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:user:ou_alex`, args: { text: 'hi alex' } },
      dmContext
    )
    expect(otherDm).toMatchObject({ ok: true })

    // Unknown waking DM partner (no dmChatId recorded) fails closed.
    const unknownDmContext: LocalActionContext = {
      ...context,
      wakingTarget: {
        key: { source: 'lark', externalId: `${APP_ID}:oc_dm_unknown` },
        place: 'Unknown',
        turnId: null,
        worktreeId: 'wt-1'
      }
    }
    client.sendMessage.mockClear()
    const unknownDm = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:user:ou_alex`, args: { text: 'hi' } },
      unknownDmContext
    )
    expect(unknownDm).toMatchObject({ ok: false, refusal: 'refused' })
    expect(client.sendMessage).not.toHaveBeenCalled()

    // Message lookup failure AND empty lookup in waking group thread both fail closed.
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_wake',
      rootMessageId: 'om_root',
      chatId: CHAT_ID,
      botId: TEST_BOT.id
    })
    const threadContext: LocalActionContext = {
      ...context,
      wakingTarget: {
        key: { source: 'lark', externalId: `${APP_ID}:omt_wake` },
        place: 'Ops',
        turnId: null,
        worktreeId: 'wt-1'
      }
    }
    client.authedGet.mockRejectedValueOnce(new Error('network blip'))
    const failClosed = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}::om_unknown`, args: { text: 'hi' } },
      threadContext
    )
    expect(failClosed).toMatchObject({ ok: false, refusal: 'refused' })

    client.authedGet.mockResolvedValueOnce({ data: { items: [] } })
    const emptyClosed = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}::om_empty`, args: { text: 'hi' } },
      threadContext
    )
    expect(emptyClosed).toMatchObject({ ok: false, refusal: 'refused' })
    expect(client.replyMessage).not.toHaveBeenCalled()
  })

  it('reports a failed file upload after Lark confirms the comment', async () => {
    let commentPosted = false
    const server = createServer((req, res) => {
      req.resume()
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok_attach', expire: 7200 }))
      } else if (
        req.url === '/open-apis/im/v1/messages?receive_id_type=chat_id' &&
        !commentPosted
      ) {
        commentPosted = true
        res.end(JSON.stringify({ code: 0, data: { message_id: 'om_comment', chat_id: CHAT_ID } }))
      } else if (req.url === '/open-apis/im/v1/files' && commentPosted) {
        res.writeHead(503).end()
      } else {
        res.writeHead(404).end()
      }
    })
    onTestFinished(() => server[Symbol.asyncDispose]())
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP address')
    }
    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec_attach',
      region: 'lark',
      baseUrl: `http://127.0.0.1:${address.port}`,
      fetchImpl: fetch
    })
    const stateStore = new LarkStateStore(':memory:')
    onTestFinished(() => stateStore.close())
    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-pdf-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'report.pdf')
    writeFileSync(filePath, '%PDF-1.4\n%%EOF\n')
    const bot = makeTestBot({ larkApps: [{ appId: APP_ID, region: 'lark' }] })

    const result = await handleLarkAttach(
      {
        stateStore,
        getRestClient: (id) => (id === APP_ID ? client : null),
        listAppStates: async () => []
      },
      { kind: 'chat', appId: APP_ID, chatId: CHAT_ID },
      'Ops Group',
      { filePath, text: 'Here is the report', postId: 'upload-503' },
      {
        bot,
        runtime: { parts: { bots: {} } },
        wakingTarget: null,
        readIsFor: async () => ({ kind: 'owner' })
      }
    )

    expect(client.lastErrors()).toMatchObject([{ path: '/open-apis/im/v1/files', httpStatus: 503 }])
    expect(result).toMatchObject({ ok: false, refusal: 'refused' })
  })

  it('falls back from image to file only on upload/4xx and returns post_uncertain on 5xx/timeout', async () => {
    const { context, client } = makeFakeRig()
    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-img-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const pngPath = join(dir, 'shot.png')
    // Valid PNG magic header so prepareLocalOutboundFile marks isImage=true.
    writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))

    // 5xx during image send -> post_uncertain, NO file upload fallback!
    client.sendMessage.mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 503,
        code: null,
        apiMessage: 'server error',
        path: '/open-apis/im/v1/messages'
      })
    )
    const uncertain = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath: pngPath, postId: 'p-503' }
      },
      context
    )
    expect(uncertain).toMatchObject({ ok: false, refusal: 'post_uncertain' })
    expect(client.uploadImage).toHaveBeenCalledTimes(1)
    expect(client.uploadFile).not.toHaveBeenCalled()

    // Definite 4xx during image send -> falls back to file upload + send.
    client.sendMessage
      .mockRejectedValueOnce(
        new LarkApiError({
          httpStatus: 400,
          code: 230001,
          apiMessage: 'bad image',
          path: '/open-apis/im/v1/messages'
        })
      )
      .mockResolvedValueOnce({ messageId: 'om_file_ok', chatId: CHAT_ID })
    const fallback = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath: pngPath, postId: 'p-400' }
      },
      context
    )
    expect(fallback).toMatchObject({ ok: true })
    expect(client.uploadFile).toHaveBeenCalledTimes(1)

    // Timeout/5xx on the comment card send returns post_uncertain, never "Nothing sent".
    client.sendMessage.mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 504,
        code: null,
        apiMessage: 'gateway timeout',
        path: '/open-apis/im/v1/messages'
      })
    )
    const commentTimeout = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath: pngPath, text: 'See chart', postId: 'p-comment-504' }
      },
      context
    )
    expect(commentTimeout).toMatchObject({ ok: false, refusal: 'post_uncertain' })
    if (!commentTimeout.ok) {
      expect(commentTimeout.message).not.toContain('Nothing sent')
    }
  })

  it('offers a colleague nobody has met to Who can ask, never as someone to message', async () => {
    const { host, context } = makeFakeRig({
      authedGet: vi.fn(async (path: string) => ({
        data: path.endsWith('/scopes')
          ? {
              scopes: ['directory:employee:search', 'directory:employee.base.name.name:read'].map(
                (scope_name) => ({ scope_name, grant_status: 1, scope_type: 'tenant' })
              )
            }
          : { users: [], has_more: false }
      })),
      authedPost: vi.fn(async () => ({
        data: {
          employees: [
            { base_info: { employee_id: 'ou_priya', name: { name: { default_value: 'Priya' } } } }
          ]
        }
      }))
    })

    const candidates = await listLarkCandidatePeople(host, APP_ID, [], 'Priya')
    expect(candidates.people).toEqual([{ openId: 'ou_priya', name: 'Priya' }])

    const found = await larkChatActions.act({ verb: 'find', ref: 'Priya', args: {} }, context)
    expect(found).toMatchObject({ ok: true, result: { matches: [] } })
  })

  it('tells namesakes apart, whoever of them is found, ticked or can already ask', () => {
    const one = { id: 'ou_old_111111', name: 'priya ' }
    const other = { id: 'ou_new_222222', name: 'Priya' }
    expect(tellNamesakesApart([other], [one, other])).toEqual([
      { ...other, name: 'Priya (ou_…222222)' }
    ])
    const saved = { ...one, name: 'Priya (ou_…111111)' }
    expect(tellNamesakesApart([saved, other], [saved, other]).map(({ name }) => name)).toEqual([
      'Priya (ou_…111111)',
      'Priya (ou_…222222)'
    ])
    expect(tellNamesakesApart([other], [other])).toEqual([other])
  })

  it('marks the Lark directory incomplete when the app has no REST client', async () => {
    const { host, context } = makeFakeRig()
    host.getRestClient = () => null

    const candidates = await listLarkCandidatePeople(host, APP_ID, [], '')
    expect(candidates.complete).toBe(false)
    expect(candidates.groups).toEqual([])
    expect(candidates.people).toEqual([{ openId: 'ou_nora', name: 'Nora' }])

    const found = await larkChatActions.act({ verb: 'find', ref: '', args: {} }, context)
    expect(found).toMatchObject({
      ok: true,
      result: {
        note: expect.stringContaining('some groups or members could not be loaded')
      }
    })
  })
})
