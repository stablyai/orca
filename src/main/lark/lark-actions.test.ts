import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { LarkApiError } from './lark-http-transport'
import type { LarkListedMessage } from './lark-rest-client'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'
import { larkChatActions } from './lark-actions'
import { larkActionUuid } from './lark-action-refs'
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

async function secondChatPageFails({ pageToken }: { pageToken?: string } = {}) {
  if (pageToken) {
    throw new Error('listing failed')
  }
  return { items: [{ chatId: CHAT_ID, name: 'Launch' }], hasMore: true, pageToken: 'more' }
}

function makeFakeRig(overrides: Record<string, unknown> = {}) {
  invalidateLarkDirectory(APP_ID)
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
    runtime: { larkHost: host },
    wakingTarget: null
  } as unknown as LocalActionContext
  return { client, host, context, stateStore }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Feishu / Lark local actions', () => {
  it('finds groups and people, decodes mentions and deleted messages on read, and paginates with --before', async () => {
    const { context, client } = makeFakeRig()
    const found = await larkChatActions.act({ verb: 'find', ref: 'Ops', args: {} }, context)
    expect(found).toMatchObject({
      ok: true,
      result: {
        matches: [{ ref: `lark:${APP_ID}:${CHAT_ID}`, label: expect.stringContaining('Ops Group') }]
      }
    })

    const read = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: { limit: 100 } },
      context
    )
    expect(client.listMessages).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 50 }))
    expect(read).toMatchObject({
      ok: true,
      result: {
        before: 'tok_next',
        messages: [
          { ref: `lark:${APP_ID}:${CHAT_ID}::om_1`, author: 'Nora', text: 'Hi @Alex check this' },
          { ref: `lark:${APP_ID}:${CHAT_ID}::om_2`, text: '[deleted message]' }
        ]
      }
    })
  })

  it('reports 230027 as not_in_place before permission-pending and maps 99991672 to needs_approval', async () => {
    const notInGroup = makeFakeRig({
      listMessages: vi.fn(async () => {
        throw new LarkApiError({
          httpStatus: 400,
          code: 230027,
          apiMessage: 'bot not in chat',
          path: '/open-apis/im/v1/messages'
        })
      })
    })
    const res1 = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: {} },
      notInGroup.context
    )
    expect(res1).toMatchObject({ ok: false, refusal: 'not_in_place' })

    const noScope = makeFakeRig({
      listMessages: vi.fn(async () => {
        throw new LarkApiError({
          httpStatus: 403,
          code: 99991672,
          apiMessage: 'im:message.group_msg required',
          path: '/open-apis/im/v1/messages'
        })
      })
    })
    const res2 = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: {} },
      noScope.context
    )
    expect(res2).toMatchObject({
      ok: false,
      refusal: 'needs_approval',
      message: expect.stringContaining('im:message.group_msg')
    })
  })

  it('refuses posting into the waking group thread but allows replying to a different top-level message in that group', async () => {
    const { context, client } = makeFakeRig({
      authedGet: vi.fn(async (path: string): Promise<Record<string, unknown>> => {
        if (path.includes('om_other_top')) {
          return {
            data: {
              items: [{ message_id: 'om_other_top', chat_id: CHAT_ID, msg_type: 'text' }]
            }
          }
        }
        return {
          data: {
            items: [
              {
                message_id: 'om_in_woke',
                chat_id: CHAT_ID,
                thread_id: 'omt_woke',
                root_id: 'om_root_woke',
                msg_type: 'text'
              }
            ]
          }
        }
      })
    })
    const wokenContext = {
      ...context,
      wakingTarget: {
        worktreeId: 'wt-1',
        key: { source: 'lark' as const, externalId: `${APP_ID}:omt_woke` },
        place: 'Ops Group',
        turnId: 1
      }
    }

    const blocked = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}::om_in_woke`, args: { text: 'dup' } },
      wokenContext
    )
    expect(blocked).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()

    const allowed = await larkChatActions.act(
      {
        verb: 'post',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_other_top`,
        args: { text: 'separate thread', postId: 'p-1' }
      },
      wokenContext
    )
    expect(allowed).toMatchObject({
      ok: true,
      result: { target: { ref: `lark:${APP_ID}:${CHAT_ID}:omt_new:om_reply_1` } }
    })
    expect(client.replyMessage).toHaveBeenCalledOnce()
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

  it('attaches a local file and verifies destination before uploading', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'hello report')

    const { context, client } = makeFakeRig()
    const attached = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:user:ou_nora`,
        args: { filePath, text: 'See attached', postId: 'p-att-1' }
      },
      context
    )
    expect(attached).toMatchObject({ ok: true })
    expect(client.uploadFile).toHaveBeenCalledOnce()
    expect(client.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('extracts Feishu 2D read-back card elements and resolves threadId on read <msg-ref>', async () => {
    const { context, client } = makeFakeRig()
    client.authedGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            message_id: 'om_root',
            chat_id: 'oc_ops',
            thread_id: 'omt_42',
            msg_type: 'interactive'
          }
        ]
      }
    })
    client.listMessages.mockResolvedValueOnce({
      items: [
        {
          messageId: 'om_root',
          chatId: 'oc_ops',
          threadId: 'omt_42',
          msgType: 'interactive',
          senderId: APP_ID,
          senderType: 'app',
          createTime: '1700000001000',
          bodyContent: JSON.stringify({
            title: '',
            elements: [[{ tag: 'text', text: 'Updated card text' }]]
          })
        }
      ],
      hasMore: false
    })
    const res = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:oc_ops::om_root`, args: { limit: 5 } },
      context
    )
    expect(client.listMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        containerId: 'omt_42',
        containerIdType: 'thread',
        cardMsgContentType: 'user_card_content'
      })
    )
    expect(res).toMatchObject({
      ok: true,
      result: {
        messages: [
          expect.objectContaining({
            ref: `lark:${APP_ID}:oc_ops:omt_42:om_root`,
            text: 'Updated card text'
          })
        ]
      }
    })
  })

  it('reads a card with its own words and names, and keeps the normal form when that is refused', async () => {
    const { client, context, stateStore } = makeFakeRig()
    stateStore.recordSeenPerson(APP_ID, 'ou_owner', 'Alice')
    const readArgs = { verb: 'read' as const, ref: `lark:${APP_ID}:${CHAT_ID}`, args: { limit: 5 } }
    const card = {
      messageId: 'om_card2_cold',
      chatId: CHAT_ID,
      msgType: 'interactive',
      senderId: 'cli_other_bot',
      senderType: 'app',
      createTime: '1700000002000'
    }
    const normal = {
      items: [
        {
          ...card,
          bodyContent: JSON.stringify({
            title: 'Probe',
            elements: [[{ tag: 'img', image_key: 'img_v3_placeholder' }]]
          })
        }
      ],
      hasMore: false
    }
    client.listMessages.mockResolvedValueOnce(normal).mockResolvedValueOnce({
      items: [
        {
          ...card,
          bodyContent: JSON.stringify({
            schema: '2.0',
            body: { elements: [{ tag: 'markdown', content: 'Hello <at id=ou_as_they_see></at>' }] }
          }),
          mentions: [{ key: '@_user_1', openId: 'ou_owner' }]
        }
      ],
      hasMore: false
    })
    expect(await larkChatActions.act(readArgs, context)).toMatchObject({
      ok: true,
      result: { messages: [expect.objectContaining({ text: 'Hello @Alice' })] }
    })

    client.listMessages.mockResolvedValueOnce(normal).mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 400,
        code: 99992402,
        apiMessage: 'field validation failed: invalid card_msg_content_type',
        path: '/open-apis/im/v1/messages'
      })
    )
    expect(await larkChatActions.act(readArgs, context)).toMatchObject({
      ok: true,
      result: { messages: [expect.objectContaining({ text: 'Probe' })] }
    })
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

  it('never takes a group name as the only one when a later page of groups fails to load', async () => {
    const { context, client } = makeFakeRig({ listChats: secondChatPageFails })
    const post = (ref: string) =>
      larkChatActions.act({ verb: 'post', ref, args: { text: 'hi team' } }, context)

    const named = await post('Launch')
    expect(named).toMatchObject({ ok: false, refusal: 'ambiguous' })
    expect(named).toMatchObject({
      message: expect.stringContaining(`lark:${APP_ID}:${CHAT_ID}`)
    })
    expect(client.sendMessage).not.toHaveBeenCalled()

    expect(await post(`lark:${APP_ID}:${CHAT_ID}`)).toMatchObject({ ok: true })
    expect(client.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('never takes a person listed so far as the only one of that name when a later page of groups fails to load', async () => {
    const { context, client } = makeFakeRig({
      listChats: secondChatPageFails,
      authedGet: vi.fn(async () => ({
        data: {
          users: [
            { member_id: 'ou_nora', name: 'Nora' },
            { member_id: 'ou_alex_listed', name: 'Alex' }
          ]
        }
      }))
    })
    const post = (ref: string) =>
      larkChatActions.act({ verb: 'post', ref, args: { text: 'hi' } }, context)

    for (const ref of ['@Alex', 'Alex']) {
      expect(await post(ref)).toMatchObject({
        ok: false,
        refusal: 'ambiguous',
        message: expect.stringContaining(`lark:${APP_ID}:user:ou_alex_listed`)
      })
    }
    expect(client.sendMessage).not.toHaveBeenCalled()

    // Exact ids, and someone who already messaged the bot, never depended on the listing.
    for (const ref of ['ou_alex_listed', `lark:${APP_ID}:user:ou_alex_listed`, '@Nora']) {
      expect(await post(ref)).toMatchObject({ ok: true })
    }
    expect(client.sendMessage).toHaveBeenCalledTimes(3)
  })

  it('still sends to a bare person name when only the member lists are partial', async () => {
    const { context, client } = makeFakeRig({
      listChats: vi.fn(async () => ({
        items: Array.from({ length: 21 }, (_, i) => ({ chatId: `oc_${i}`, name: `Group ${i}` })),
        hasMore: false
      }))
    })
    expect(
      await larkChatActions.act({ verb: 'post', ref: 'Nora', args: { text: 'hi' } }, context)
    ).toMatchObject({ ok: true })
    expect(client.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ receiveIdType: 'open_id', receiveId: 'ou_nora' })
    )
  })

  it('answers a thread read with a ref that posts back into that thread', async () => {
    const { context, client } = makeFakeRig()
    client.authedGet.mockResolvedValue({
      data: { items: [{ message_id: 'om_in', chat_id: CHAT_ID, thread_id: 'omt_abc' }] }
    })
    for (const ref of [`lark:${APP_ID}:${CHAT_ID}:omt_abc`, `lark:${APP_ID}:${CHAT_ID}::om_in`]) {
      expect(await larkChatActions.act({ verb: 'read', ref, args: {} }, context)).toMatchObject({
        ok: true,
        result: { target: { ref: `lark:${APP_ID}:${CHAT_ID}:omt_abc` } }
      })
    }
    await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}:omt_abc`, args: { text: 'in thread' } },
      context
    )
    expect(client.replyMessage).toHaveBeenCalledOnce()
    expect(client.sendMessage).not.toHaveBeenCalled()

    expect(
      await larkChatActions.act(
        { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: {} },
        context
      )
    ).toMatchObject({ ok: true, result: { target: { ref: `lark:${APP_ID}:${CHAT_ID}` } } })
  })

  it('produces stable <=50 char dedup uuids per postId and step suffix', () => {
    const longId = `post-${'x'.repeat(80)}`
    const u1 = larkActionUuid(longId)
    const u2 = larkActionUuid(longId)
    const uf = larkActionUuid(longId, 'f')
    const uc = larkActionUuid(longId, 'c')
    expect(u1).toBe(u2)
    expect(u1!.length).toBeLessThanOrEqual(50)
    expect(uf!.length).toBeLessThanOrEqual(50)
    expect(uc).not.toBe(uf)
    expect(larkActionUuid(undefined)).toBeUndefined()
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

  it('sends long-post file first, treats file refusal as failure, and never says Nothing sent after file went out', async () => {
    const { context, client } = makeFakeRig()
    const big = 'A'.repeat(28_000)

    // File send fails on card step -> file was sent first; error never says "Nothing sent".
    const order: string[] = []
    client.sendMessage.mockImplementation(async (input) => {
      order.push(input?.msgType ?? '')
      if (input?.msgType === 'interactive') {
        throw new LarkApiError({
          httpStatus: 400,
          code: 999,
          apiMessage: 'card failed',
          path: '/open-apis/im/v1/messages'
        })
      }
      return { messageId: 'om_file_1', chatId: CHAT_ID }
    })
    const partial = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}`, args: { text: big, postId: 'p-big-1' } },
      context
    )
    expect(order).toEqual(['file', 'interactive'])
    expect(partial).toMatchObject({ ok: false })
    if (!partial.ok) {
      expect(partial.message).not.toContain('Nothing sent')
      expect(partial.message).toContain('file was already sent')
    }

    // Returned refusal from thread root lookup on file send fails (not ok).
    client.listMessages.mockResolvedValueOnce({ items: [], hasMore: false })
    const refusedFile = await larkChatActions.act(
      {
        verb: 'post',
        ref: `lark:${APP_ID}:${CHAT_ID}:omt_missing`,
        args: { text: big, postId: 'p-big-2' }
      },
      context
    )
    expect(refusedFile).toMatchObject({ ok: false, refusal: 'not_found' })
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

  it('removes only this app’s own reaction and guards same-tenant second app in waking group', async () => {
    const { context, client, host, stateStore } = makeFakeRig()
    client.authedGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            reaction_id: 'rx_other_app',
            reaction_type: { emoji_type: 'THUMBSUP' },
            operator: { operator_id: 'cli_other_bot', operator_type: 'app' }
          },
          {
            reaction_id: 'rx_mine',
            reaction_type: { emoji_type: 'THUMBSUP' },
            operator: { operator_id: APP_ID, operator_type: 'app' }
          }
        ]
      }
    })
    await larkChatActions.act(
      {
        verb: 'react',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_1`,
        args: { emoji: ':thumbsup:', remove: true }
      },
      context
    )
    expect(client.deleteReaction).toHaveBeenCalledWith('om_1', 'rx_mine')

    // Second app of the same bot in the same tenant cannot post into the waking group thread.
    const SECOND_APP = 'cli_second_app'
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_shared',
      rootMessageId: 'om_root',
      chatId: CHAT_ID,
      botId: TEST_BOT.id
    })
    const dualBot = {
      ...TEST_BOT,
      larkApps: [
        { appId: APP_ID, region: 'feishu' as const, tenantName: 'Acme' },
        { appId: SECOND_APP, region: 'feishu' as const, tenantName: 'Acme' }
      ]
    }
    const dualHost = { ...host, getRestClient: () => client }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context for dual-app tenant guard.
    const dualContext = {
      bot: dualBot,
      runtime: { larkHost: dualHost },
      wakingTarget: {
        key: { source: 'lark', externalId: `${APP_ID}:omt_shared` },
        place: 'Ops',
        worktreeId: 'wt-1'
      }
    } as unknown as LocalActionContext
    const crossAppWake = await larkChatActions.act(
      { verb: 'post', ref: `lark:${SECOND_APP}:${CHAT_ID}:omt_shared`, args: { text: 'dup' } },
      dualContext
    )
    expect(crossAppWake).toMatchObject({ ok: false, refusal: 'use_reply' })
  })
})
