import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LARK_HANDLERS } from '../../cli/lark/lark'
import { LARK_COMMAND_SPECS } from '../../cli/specs/lark'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { LarkApiError } from './lark-http-transport'
import type { LarkListedMessage } from './lark-rest-types'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'
import { larkChatActions } from './lark-actions'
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
    sendMessage: vi.fn(async () => ({ messageId: 'om_sent_1', chatId: CHAT_ID })),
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
    sessionId: 'sess-1',
    runtime: { larkHost: host },
    wakingTarget: null,
    actsFor: 'owner',
    signal: new AbortController().signal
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

  it('registers orca lark specs and refuses cross-app refs before RPC', async () => {
    expect(LARK_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual([
      'lark find',
      'lark check',
      'lark read',
      'lark post',
      'lark attach',
      'lark react',
      'lark edit',
      'lark delete'
    ])
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    const call = vi.fn()
    await expect(
      LARK_HANDLERS['lark post']({
        flags: new Map([
          ['ref', 'slack:T1:C1'],
          ['text', 'wrong app']
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is accessed.
        client: { call } as never,
        cwd: process.cwd(),
        json: false
      })
    ).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('Nothing sent.')
    })
    expect(call).not.toHaveBeenCalled()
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
      expect.objectContaining({ containerId: 'omt_42', containerIdType: 'thread' })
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
})
