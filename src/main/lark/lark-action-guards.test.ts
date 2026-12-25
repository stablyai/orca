import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { larkChatActions } from './lark-actions'
import { replyPreferringThread } from './lark-bridge-delivery'
import { LarkApiError } from './lark-http-transport'
import { sendLarkFiles } from './lark-outbound-files'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'
import { recordLarkSentReply } from './lark-topic-history'

const APP_ID = 'cli_guard_app'
const BOT_OPEN_ID = 'ou_guard_bot'
const CHAT_ID = 'oc_group_guard'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with only the Bot fields larkChatActions reads.
const TEST_BOT = {
  id: 'bot-guard',
  name: 'Scout',
  larkApps: [{ appId: APP_ID, region: 'lark' as const, tenantName: 'Acme', botName: 'Scout' }]
} as unknown as Bot

function makeRig(options?: {
  wakingTarget?: LocalActionContext['wakingTarget']
  signal?: AbortSignal
}) {
  invalidateLarkDirectory(APP_ID)
  const stateStore = new LarkStateStore(':memory:')
  stateStore.upsertThread({
    appId: APP_ID,
    threadId: 'omt_woke',
    rootMessageId: 'om_root_woke',
    chatId: CHAT_ID,
    botId: 'bot-guard'
  })
  const client = {
    listChats: vi.fn(async () => ({ items: [{ chatId: CHAT_ID, name: 'Ops' }], hasMore: false })),
    listChatMembers: vi.fn(async () => ({ items: [], hasMore: false })),
    getChat: vi.fn(async () => ({ chatId: CHAT_ID, name: 'Ops' })),
    listMessages: vi.fn(async (): Promise<{ items: LarkListedMessage[]; hasMore: boolean }> => ({
      items: [],
      hasMore: false
    })),
    sendMessage: vi.fn(async (_input?: Parameters<LarkRestClient['sendMessage']>[0]) => ({
      messageId: 'om_sent',
      chatId: CHAT_ID
    })),
    replyMessage: vi.fn(async () => ({
      messageId: 'om_reply',
      chatId: CHAT_ID,
      threadId: 'omt_other'
    })),
    patchCardMessage: vi.fn(async () => undefined),
    deleteMessage: vi.fn(async () => undefined),
    addReaction: vi.fn(async () => ({ reactionId: 'rx_1' })),
    deleteReaction: vi.fn(async () => undefined),
    uploadFile: vi.fn(async (_input?: Parameters<LarkRestClient['uploadFile']>[0]) => ({
      fileKey: 'file_k1'
    })),
    uploadImage: vi.fn(async () => ({ imageKey: 'img_k1' })),
    authedGet: vi.fn(async (): Promise<Record<string, unknown>> => ({ data: { items: [] } })),
    authedPut: vi.fn(async () => ({}))
  }
  const host = {
    stateStore,
    getRestClient: (id: string) => (id === APP_ID ? client : null),
    listAppStates: vi.fn(async () => [
      { appId: APP_ID, botOpenId: BOT_OPEN_ID, groupMsgStatus: 'active' }
    ])
  }
  const context: LocalActionContext = {
    bot: TEST_BOT,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime stub exposing only larkHost.
    runtime: { larkHost: host } as unknown as LocalActionContext['runtime'],
    wakingTarget: options?.wakingTarget ?? null,
    ...(options?.signal ? { signal: options.signal } : {})
  }
  return { client, host, context, stateStore }
}

describe('lark action review guards', () => {
  it('keeps tool replies quoted even when a native topic shares the root', async () => {
    const { context, client, stateStore } = makeRig()
    stateStore.upsertThread({
      appId: APP_ID,
      chatId: CHAT_ID,
      botId: TEST_BOT.id,
      threadId: 'om_root_woke',
      rootMessageId: 'om_root_woke',
      quoteReply: true
    })
    client.authedGet.mockResolvedValueOnce({
      data: { items: [{ message_id: 'om_child', root_id: 'om_root_woke', chat_id: CHAT_ID }] }
    })
    client.authedGet.mockResolvedValueOnce({
      data: { items: [{ message_id: 'om_root_woke', chat_id: CHAT_ID }] }
    })
    for (const [thread, messageId] of [
      ['', 'om_root_woke'],
      ['', 'om_child'],
      ['omt_woke', 'om_root_woke']
    ] as const) {
      const result = await larkChatActions.act(
        {
          verb: 'post',
          ref: `lark:${APP_ID}:${CHAT_ID}:${thread}:${messageId}`,
          args: { text: 'Update' }
        },
        context
      )
      expect(result.ok).toBe(true)
      expect(client.replyMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ messageId, replyInThread: thread !== '' })
      )
    }
  })

  it('verifies actual message chat/thread before excluding waking target, even with a spoofed chatId or unindexed omt_ thread', async () => {
    const waking = {
      key: { source: 'lark' as const, externalId: `${APP_ID}:omt_woke` },
      place: 'Ops',
      turnId: null,
      worktreeId: 'ws-1'
    }
    const { client, context } = makeRig({ wakingTarget: waking })
    client.authedGet.mockResolvedValueOnce({
      data: {
        items: [
          {
            message_id: 'om_child',
            chat_id: CHAT_ID,
            thread_id: 'omt_woke',
            root_id: 'om_root_woke',
            msg_type: 'text'
          }
        ]
      }
    })
    const spoofed = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:oc_spoofed::om_child`, args: { text: 'leak' } },
      context
    )
    expect(spoofed).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()

    // Also blocks when the waking thread is an unindexed omt_ container.
    const unindexed = makeRig({
      wakingTarget: {
        key: { source: 'lark' as const, externalId: `${APP_ID}:omt_unindexed` },
        place: 'Ops',
        turnId: null,
        worktreeId: 'ws-1'
      }
    })
    unindexed.client.authedGet.mockResolvedValueOnce({
      data: {
        items: [
          { message_id: 'om_u', chat_id: CHAT_ID, thread_id: 'omt_unindexed', msg_type: 'text' }
        ]
      }
    })
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_ID}:oc_other::om_u`, args: { text: 'leak' } },
        unindexed.context
      )
    ).toMatchObject({ ok: false, refusal: 'use_reply' })

    // Verified different thread remains permitted.
    client.authedGet.mockResolvedValueOnce({
      data: {
        items: [
          { message_id: 'om_diff', chat_id: 'oc_other', thread_id: 'omt_other', msg_type: 'text' }
        ]
      }
    })
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_ID}:oc_other::om_diff`, args: { text: 'ok' } },
        context
      )
    ).toMatchObject({ ok: true })
    expect(client.replyMessage).toHaveBeenCalledTimes(1)
  })

  it('validates destination and resolves thread root before reading or uploading files in attach and long post', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-lark-attach-guard-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'hello')

    const { client, context } = makeRig()
    // Workspace ref rejected before reading/uploading file.
    const wsRes = await larkChatActions.act(
      { verb: 'attach', ref: `lark:${APP_ID}:workspace`, args: { filePath } },
      context
    )
    expect(wsRes).toMatchObject({ ok: false, refusal: 'invalid_args' })
    expect(client.uploadFile).not.toHaveBeenCalled()
    expect(client.uploadImage).not.toHaveBeenCalled()

    // Unknown thread rejected before uploading file on attach.
    client.listMessages.mockResolvedValueOnce({ items: [], hasMore: false })
    const missingThreadAttach = await larkChatActions.act(
      { verb: 'attach', ref: `lark:${APP_ID}:${CHAT_ID}:omt_missing`, args: { filePath } },
      context
    )
    expect(missingThreadAttach).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(client.uploadFile).not.toHaveBeenCalled()

    // Unknown thread rejected before uploading reply.md on >24KB long post.
    client.listMessages.mockResolvedValueOnce({ items: [], hasMore: false })
    const missingThreadLongPost = await larkChatActions.act(
      {
        verb: 'post',
        ref: `lark:${APP_ID}:${CHAT_ID}:omt_missing`,
        args: { text: 'x'.repeat(28_000) }
      },
      context
    )
    expect(missingThreadLongPost).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(client.uploadFile).not.toHaveBeenCalled()
  })

  it('paginates reaction listing on --remove and sets post_uncertain only after a reaction write is attempted', async () => {
    const { client, context } = makeRig()
    client.authedGet
      .mockResolvedValueOnce({
        data: {
          has_more: true,
          page_token: 'p2',
          items: [
            {
              reaction_id: 'rx_other',
              reaction_type: { emoji_type: 'THUMBSUP' },
              operator: { operator_id: 'ou_someone', operator_type: 'user' }
            }
          ]
        }
      })
      .mockResolvedValueOnce({
        data: {
          has_more: false,
          items: [
            {
              reaction_id: 'rx_page2',
              reaction_type: { emoji_type: 'THUMBSUP' },
              operator: { operator_id: APP_ID, operator_type: 'app' }
            }
          ]
        }
      })
    const removed = await larkChatActions.act(
      {
        verb: 'react',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_m1`,
        args: { emoji: '👍', remove: true }
      },
      context
    )
    expect(removed).toMatchObject({ ok: true })
    expect(client.authedGet).toHaveBeenCalledWith(expect.stringContaining('page_token=p2'))
    expect(client.deleteReaction).toHaveBeenCalledWith('om_m1', 'rx_page2')

    // 5xx during listLarkReactions (no write attempted) -> refused, not post_uncertain.
    client.authedGet.mockRejectedValueOnce(
      new LarkApiError({ httpStatus: 502, code: null, apiMessage: 'bad gateway', path: '/rx' })
    )
    const listErr = await larkChatActions.act(
      {
        verb: 'react',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_m1`,
        args: { emoji: '👍', remove: true }
      },
      context
    )
    expect(listErr).toMatchObject({ ok: false, refusal: 'refused' })

    // 5xx during addReaction (write attempted) -> post_uncertain.
    client.addReaction.mockRejectedValueOnce(
      new LarkApiError({ httpStatus: 504, code: null, apiMessage: 'timeout', path: '/rx' })
    )
    const addErr = await larkChatActions.act(
      { verb: 'react', ref: `lark:${APP_ID}:${CHAT_ID}::om_m1`, args: { emoji: '👍' } },
      context
    )
    expect(addErr).toMatchObject({ ok: false, refusal: 'post_uncertain' })
  })

  it('does not broaden failed read <msg-ref> to chat, labels other apps by senderId, and prefers full API card text over clipped cache', async () => {
    const { client, context } = makeRig()
    // Failed getLarkMessage on read <msg-ref> returns error without listing whole chat.
    client.authedGet.mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 404,
        code: 230011,
        apiMessage: 'message not found',
        path: '/open-apis/im/v1/messages/om_gone'
      })
    )
    const failedLookup = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}::om_gone`, args: { limit: 5 } },
      context
    )
    expect(failedLookup).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(client.listMessages).not.toHaveBeenCalled()

    // Full >2000 char API card body is not overwritten by 2000-char clipped sentReplies cache,
    // and another app's message uses its senderId rather than this bot's botName.
    const fullText = `${'A'.repeat(2100)}TAIL_MARKER`
    recordLarkSentReply('om_long_own', fullText)
    client.listMessages.mockResolvedValueOnce({
      items: [
        {
          messageId: 'om_other_app',
          chatId: CHAT_ID,
          msgType: 'text',
          senderId: 'cli_other_bot',
          senderType: 'app',
          createTime: '1700000002000',
          bodyContent: JSON.stringify({ text: 'From other app' })
        },
        {
          messageId: 'om_long_own',
          chatId: CHAT_ID,
          msgType: 'interactive',
          senderId: APP_ID,
          senderType: 'app',
          createTime: '1700000001000',
          bodyContent: JSON.stringify({
            schema: '2.0',
            body: { elements: [{ tag: 'markdown', content: fullText }] }
          })
        }
      ],
      hasMore: false
    })
    const res = await larkChatActions.act(
      { verb: 'read', ref: `lark:${APP_ID}:${CHAT_ID}`, args: { limit: 5 } },
      context
    )
    expect(res).toMatchObject({
      ok: true,
      result: {
        messages: [
          expect.objectContaining({ label: 'om_long_own', author: 'Scout', text: fullText }),
          expect.objectContaining({
            label: 'om_other_app',
            author: 'cli_other_bot',
            text: 'From other app'
          })
        ]
      }
    })
  })

  it.each(['post', 'attach', 'files'] as const)(
    "still tries a plain reply when an empty 403 meets the assistant's own %s in a thread",
    async (way) => {
      const { client, host, context } = makeRig()
      const disabled = new Set<string>()
      Object.assign(host, { bridge: { replyInThreadDisabled: disabled } })
      client.listMessages.mockImplementation(async () => ({
        items: [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the ids are read.
          { messageId: 'om_root_woke', chatId: CHAT_ID, msgType: 'text' } as LarkListedMessage
        ],
        hasMore: false
      }))
      const inThread: boolean[] = []
      const reply = async (input: { replyInThread?: boolean }) => {
        inThread.push(input.replyInThread === true)
        if (input.replyInThread) {
          throw new LarkApiError({
            httpStatus: 403,
            code: null,
            apiMessage: 'empty response',
            path: '/open-apis/im/v1/messages/om_root_woke/reply'
          })
        }
        return { messageId: 'om_plain', chatId: CHAT_ID, threadId: 'omt_woke' }
      }
      Object.assign(client, { replyMessage: reply })
      const dir = mkdtempSync(join(tmpdir(), 'lark-own-file-'))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      const path = join(dir, 'notes.txt')
      writeFileSync(path, 'notes')
      if (way === 'files') {
        const sent = await sendLarkFiles({
          stateStore: host.stateStore,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub with the calls it makes.
          getClient: () => client as unknown as LarkRestClient,
          getBotNameForApp: () => 'Scout',
          replyInThreadDisabled: disabled,
          drainReplies: async () => undefined,
          externalId: `${APP_ID}:omt_woke`,
          replyId: 'r1',
          files: [{ path, name: 'notes.txt', isImage: false }]
        })
        expect(sent).toEqual({ sent: 1 })
      } else {
        const args = way === 'post' ? { text: 'Wait with `sleep 70`' } : { filePath: path }
        const ref = `lark:${APP_ID}:${CHAT_ID}:omt_woke`
        expect(await larkChatActions.act({ verb: way, ref, args }, context)).toMatchObject({
          ok: true
        })
      }
      expect(inThread).toEqual([true, false])
      expect(disabled.size).toBe(1)
    }
  )

  it('propagates HTTP 408 from replyPreferringThread without retrying plain reply or disabling threads', async () => {
    const disabled = new Set<string>()
    const reply = vi.fn(async () => {
      throw new LarkApiError({
        httpStatus: 408,
        code: null,
        apiMessage: 'request timeout',
        path: '/reply'
      })
    })
    await expect(replyPreferringThread(reply, disabled, APP_ID, CHAT_ID)).rejects.toBeInstanceOf(
      LarkApiError
    )
    expect(reply).toHaveBeenCalledTimes(1)
    expect(disabled.size).toBe(0)
  })

  it('aborts before outbound send when LocalActionContext.signal aborts during pre-flight', async () => {
    const controller = new AbortController()
    const { client, context } = makeRig({ signal: controller.signal })
    client.listMessages.mockImplementationOnce(async () => {
      controller.abort()
      return {
        items: [{ messageId: 'om_root', chatId: CHAT_ID, msgType: 'text' }],
        hasMore: false
      }
    })
    const res = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}:omt_new`, args: { text: 'hello' } },
      context
    )
    expect(res).toMatchObject({ ok: false, refusal: 'request_aborted' })
    expect(client.replyMessage).not.toHaveBeenCalled()
  })

  it('refuses thread refs into a waking non-thread chat or DM, even with a spoofed chatId', async () => {
    const dmWaking = {
      key: { source: 'lark' as const, externalId: `${APP_ID}:oc_waking_dm` },
      place: 'DM',
      turnId: null,
      worktreeId: 'ws-1'
    }
    const { client, context } = makeRig({ wakingTarget: dmWaking })
    // Direct thread ref naming the waking non-thread chat -> refused immediately.
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_ID}:oc_waking_dm:omt_dm1`, args: { text: 'dup' } },
        context
      )
    ).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()

    // Spoofed chatId on a thread ref whose root actually sits in the waking DM -> refused.
    client.listMessages.mockResolvedValueOnce({
      items: [{ messageId: 'om_dm_root', chatId: 'oc_waking_dm', msgType: 'text' }],
      hasMore: false
    })
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_ID}:oc_spoofed:omt_dm2`, args: { text: 'dup' } },
        context
      )
    ).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()
  })

  it('refuses react --remove when reaction pagination hits the page cap without finding own reaction', async () => {
    const { client, context } = makeRig()
    let n = 0
    client.authedGet.mockImplementation(async () => ({
      data: {
        has_more: true,
        page_token: `tok_${++n}`,
        items: [
          {
            reaction_id: `rx_${n}`,
            reaction_type: { emoji_type: 'THUMBSUP' },
            operator: { operator_id: 'ou_other', operator_type: 'user' }
          }
        ]
      }
    }))
    const res = await larkChatActions.act(
      {
        verb: 'react',
        ref: `lark:${APP_ID}:${CHAT_ID}::om_many_rx`,
        args: { emoji: '👍', remove: true }
      },
      context
    )
    expect(res).toMatchObject({ ok: false, refusal: 'refused' })
    expect(client.deleteReaction).not.toHaveBeenCalled()
  })

  it('gates plain-reply fallback in sendLarkToDestination on signal abort', async () => {
    const controller = new AbortController()
    const { client, context } = makeRig({ signal: controller.signal })
    client.replyMessage.mockImplementationOnce(async () => {
      controller.abort()
      throw new LarkApiError({
        httpStatus: 400,
        code: 230001,
        apiMessage: 'reply_in_thread not supported',
        path: '/reply'
      })
    })
    const res = await larkChatActions.act(
      { verb: 'post', ref: `lark:${APP_ID}:${CHAT_ID}::om_m2`, args: { text: 'hi' } },
      context
    )
    expect(res).toMatchObject({ ok: false, refusal: 'request_aborted' })
    expect(client.replyMessage).toHaveBeenCalledTimes(1)
  })

  it('guards non-user waking destinations across apps even when stored tenantName labels differ', async () => {
    const SECOND_APP = 'cli_second_app'
    const dmWaking = {
      key: { source: 'lark' as const, externalId: `${APP_ID}:omt_woke` },
      place: 'Ops',
      turnId: null,
      worktreeId: 'ws-1'
    }
    const { client, host, context } = makeRig({ wakingTarget: dmWaking })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture with only the Bot fields larkChatActions reads.
    const multiAppBot = {
      id: 'bot-guard',
      name: 'Scout',
      larkApps: [
        { appId: APP_ID, region: 'lark' as const, tenantName: 'Acme Old', botName: 'Scout' },
        { appId: SECOND_APP, region: 'lark' as const, tenantName: 'Acme Renamed', botName: 'Scout' }
      ]
    } as unknown as Bot
    const multiHost = {
      ...host,
      getRestClient: (id: string) => (id === APP_ID || id === SECOND_APP ? client : null)
    }
    const multiCtx: LocalActionContext = {
      ...context,
      bot: multiAppBot,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime stub exposing only larkHost.
      runtime: { larkHost: multiHost } as unknown as LocalActionContext['runtime']
    }
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${SECOND_APP}:${CHAT_ID}:omt_woke`, args: { text: 'dup' } },
        multiCtx
      )
    ).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()

    // Cross-app user DM remains allowed because open_ids are app-scoped.
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${SECOND_APP}:user:ou_other`, args: { text: 'ok' } },
        multiCtx
      )
    ).toMatchObject({ ok: true })
  })

  it('fails closed for thread refs whose root lookup returns empty items or lacks chatId on both post and attach', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-lark-root-fail-closed-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'note.txt')
    writeFileSync(filePath, 'hi')

    const dmWaking = {
      key: { source: 'lark' as const, externalId: `${APP_ID}:oc_waking_dm` },
      place: 'DM',
      turnId: null,
      worktreeId: 'ws-1'
    }
    const { client, context } = makeRig({ wakingTarget: dmWaking })

    // Empty items on post -> refused (fail closed), no send.
    client.listMessages.mockResolvedValueOnce({ items: [], hasMore: false })
    expect(
      await larkChatActions.act(
        { verb: 'post', ref: `lark:${APP_ID}:oc_other:omt_empty`, args: { text: 'x' } },
        context
      )
    ).toMatchObject({ ok: false, refusal: 'refused' })

    // Root message without chatId on attach -> refused (fail closed), no upload/send.
    client.listMessages.mockResolvedValueOnce({
      items: [{ messageId: 'om_no_chat', msgType: 'text' }],
      hasMore: false
    })
    expect(
      await larkChatActions.act(
        { verb: 'attach', ref: `lark:${APP_ID}:oc_other:omt_no_chat`, args: { filePath } },
        context
      )
    ).toMatchObject({ ok: false, refusal: 'refused' })
    expect(client.uploadFile).not.toHaveBeenCalled()
    expect(client.replyMessage).not.toHaveBeenCalled()
  })

  it('skips summary card and preserves file-sent note when signal aborts after long-post file sends', async () => {
    const controller = new AbortController()
    const { client, context } = makeRig({ signal: controller.signal })
    client.sendMessage.mockImplementationOnce(async () => {
      controller.abort()
      return { messageId: 'om_file_only', chatId: CHAT_ID }
    })
    const res = await larkChatActions.act(
      {
        verb: 'post',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { text: 'x'.repeat(28_000) }
      },
      context
    )
    expect(res).toMatchObject({
      ok: false,
      refusal: 'request_aborted',
      message: expect.stringContaining('The full reply file was already sent; do not resend it.')
    })
    expect(client.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('delivers an oversized attach comment via reply.md and summary card before the file, and never says Nothing sent after reply.md went out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-long-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'attached body')
    const big = 'B'.repeat(32_000)

    const { client, context } = makeRig()
    const sent: { msgType: string; content: unknown; uuid?: string }[] = []
    client.sendMessage.mockImplementation(async (input) => {
      sent.push({ msgType: input?.msgType ?? '', content: input?.content, uuid: input?.uuid })
      return { messageId: `om_att_${sent.length}`, chatId: CHAT_ID }
    })

    const attached = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath, text: big, postId: 'p-att-long-1' }
      },
      context
    )
    expect(attached).toMatchObject({ ok: true })
    expect(client.uploadFile.mock.calls.map((call) => call[0]?.fileName)).toEqual([
      'reply.md',
      'report.txt'
    ])
    expect(client.uploadFile.mock.calls[0]?.[0]?.bytes).toEqual(Buffer.from(big))
    expect(sent.map((entry) => entry.msgType)).toEqual(['file', 'interactive', 'file'])
    expect(Buffer.byteLength(JSON.stringify(sent[1]?.content), 'utf-8')).toBeLessThanOrEqual(
      24 * 1024
    )
    expect(new Set(sent.map((entry) => entry.uuid)).size).toBe(3)

    // Summary card failure after reply.md went out never claims "Nothing sent" and stops before uploading the attached file.
    const partialRig = makeRig()
    const partialOrder: string[] = []
    partialRig.client.sendMessage.mockImplementation(async (input) => {
      partialOrder.push(input?.msgType ?? '')
      if (input?.msgType === 'interactive') {
        throw new LarkApiError({
          httpStatus: 400,
          code: 999,
          apiMessage: 'card failed',
          path: '/open-apis/im/v1/messages'
        })
      }
      return { messageId: 'om_att_file_1', chatId: CHAT_ID }
    })
    const partial = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath, text: big, postId: 'p-att-long-2' }
      },
      partialRig.context
    )
    expect(partialOrder).toEqual(['file', 'interactive'])
    expect(partialRig.client.uploadFile).toHaveBeenCalledTimes(1)
    expect(partial).toMatchObject({ ok: false })
    if (!partial.ok) {
      expect(partial.message).not.toContain('Nothing sent')
      expect(partial.message).toContain('full comment file was already sent')
    }
  })

  it('aborts before uploading the attachment when signal aborts during the oversized attach summary card', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-attach-abort-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'attached body')
    const controller = new AbortController()
    const { client, context } = makeRig({ signal: controller.signal })
    client.sendMessage.mockImplementation(async (input) => {
      if (input?.msgType === 'interactive') {
        controller.abort()
      }
      return { messageId: `om_${input?.msgType ?? 'msg'}`, chatId: CHAT_ID }
    })

    const res = await larkChatActions.act(
      {
        verb: 'attach',
        ref: `lark:${APP_ID}:${CHAT_ID}`,
        args: { filePath, text: 'B'.repeat(32_000), postId: 'p-att-abort-1' }
      },
      context
    )
    expect(res).toMatchObject({
      ok: false,
      refusal: 'request_aborted',
      message: expect.stringContaining('The comment text was already posted; send only the file.')
    })
    if (!res.ok) {
      expect(res.message).not.toContain('Nothing sent')
    }
    expect(client.uploadFile.mock.calls.map((call) => call[0]?.fileName)).toEqual(['reply.md'])
    expect(client.sendMessage).toHaveBeenCalledTimes(2)
  })
})
