import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { formatLarkChatRef, formatLarkWorkspaceRef } from './lark-action-refs'
import { larkChatActions } from './lark-actions'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'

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
    runtime: {
      parts: {
        bots: {
          larkHost: host
        }
      }
    } as unknown as LocalActionContext['runtime'],
    wakingTarget: options?.wakingTarget ?? null,
    readIsFor: async () => ({ kind: 'owner' }),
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

  it('protects a waking quote and its replies after the local record is evicted', async () => {
    const { client, context } = makeRig({
      wakingTarget: {
        key: { source: 'lark', externalId: `${APP_ID}:om_evicted` },
        place: 'Ops',
        turnId: null,
        worktreeId: 'ws-1'
      }
    })
    client.authedGet.mockResolvedValueOnce({
      data: { items: [{ message_id: 'om_child', chat_id: CHAT_ID, root_id: 'om_evicted' }] }
    })
    for (const id of ['om_child', 'om_evicted']) {
      expect(
        await larkChatActions.act(
          { verb: 'post', ref: `lark:${APP_ID}:oc_other::${id}`, args: { text: 'duplicate' } },
          context
        )
      ).toMatchObject({ ok: false, refusal: 'use_reply' })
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

  it('refuses a second answer into the topic that a paused answer opened, and allows another topic', async () => {
    const SECOND_APP = 'cli_second_app'
    const { client, host, context, stateStore } = makeRig({
      wakingTarget: {
        key: { source: 'lark' as const, externalId: `${APP_ID}:om_asked` },
        place: 'Ops',
        turnId: null,
        worktreeId: 'ws-1'
      }
    })
    const [larkApp] = TEST_BOT.larkApps!
    const twoApps: LocalActionContext = {
      ...context,
      bot: { ...TEST_BOT, larkApps: [larkApp!, { ...larkApp!, appId: SECOND_APP }] },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime stub exposing only larkHost.
      runtime: {
        parts: {
          bots: {
            larkHost: { ...host, getRestClient: () => client }
          }
        }
      } as unknown as LocalActionContext['runtime']
    }
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'om_asked',
      rootMessageId: 'om_asked',
      chatId: CHAT_ID,
      botId: 'bot-guard',
      unopened: true
    })
    const post = (messageId: string, appId = APP_ID) => {
      client.listMessages.mockResolvedValue({
        items: [{ messageId, chatId: CHAT_ID, msgType: 'text' }],
        hasMore: false
      })
      const ref = `lark:${appId}:${CHAT_ID}:omt_of_${messageId}`
      return larkChatActions.act({ verb: 'post', ref, args: { text: 'answer' } }, twoApps)
    }
    expect(await post('om_asked')).toMatchObject({ ok: false, refusal: 'use_reply' })
    // The assistant's second app has followed that topic since the answer opened it.
    stateStore.upsertThread({
      appId: SECOND_APP,
      threadId: 'omt_of_om_asked',
      rootMessageId: 'om_asked',
      chatId: CHAT_ID,
      botId: 'bot-guard'
    })
    expect(await post('om_asked', SECOND_APP)).toMatchObject({ ok: false, refusal: 'use_reply' })
    expect(client.replyMessage).not.toHaveBeenCalled()
    expect(await post('om_else')).toMatchObject({ ok: true })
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

  it('takes a #name only for a group, never for a person who shares it', async () => {
    const postToHashNora = async (groupName: string) => {
      const { client, context, stateStore } = makeRig()
      stateStore.recordSeenPerson(APP_ID, 'ou_nora', 'Nora')
      client.listChats.mockResolvedValue({
        items: [{ chatId: CHAT_ID, name: groupName }],
        hasMore: false
      })
      const answer = await larkChatActions.act(
        { verb: 'post', ref: '#Nora', args: { text: 'hi team' } },
        context
      )
      return { answer, sentTo: client.sendMessage.mock.calls.map(([input]) => input?.receiveId) }
    }
    expect(await postToHashNora('Ops')).toMatchObject({
      answer: { ok: false, refusal: 'not_found' },
      sentTo: []
    })
    for (const groupName of ['Nora', '#Nora']) {
      expect(await postToHashNora(groupName)).toMatchObject({
        answer: { ok: true },
        sentTo: [CHAT_ID]
      })
    }
  })

  it.each(['first', 'last'])(
    'refuses #Engineering when the %s workspace fails to list groups',
    async (order) => {
      const { client, host, context } = makeRig()
      const failedAppId = 'cli_failed_app'
      invalidateLarkDirectory(failedAppId)
      const failedClient = { ...client, listChats: vi.fn().mockRejectedValue(new Error('offline')) }
      host.getRestClient = (id) =>
        id === failedAppId ? failedClient : id === APP_ID ? client : null
      const app = { appId: APP_ID, region: 'lark' as const, tenantName: 'Acme', botName: 'Scout' }
      const failedApp = { ...app, appId: failedAppId, tenantName: 'Other' }
      const larkApps = order === 'first' ? [failedApp, app] : [app, failedApp]
      const multiCtx = { ...context, bot: { ...TEST_BOT, larkApps } }
      client.listChats.mockResolvedValue({
        items: [{ chatId: CHAT_ID, name: 'Engineering' }],
        hasMore: false
      })
      const post = (ref: string, workspace?: string) =>
        larkChatActions.act({ verb: 'post', ref, args: { text: 'hi team', workspace } }, multiCtx)

      expect(await post('#Engineering')).toMatchObject({ ok: false, refusal: 'ambiguous' })
      expect(client.sendMessage).not.toHaveBeenCalled()
      expect(await post('#Engineering', formatLarkWorkspaceRef(APP_ID))).toMatchObject({ ok: true })
      expect(await post(formatLarkChatRef(APP_ID, CHAT_ID))).toMatchObject({ ok: true })
      expect(await post(CHAT_ID)).toMatchObject({ ok: true })
      expect(client.sendMessage.mock.calls.map(([input]) => input?.receiveId)).toEqual([
        CHAT_ID,
        CHAT_ID,
        CHAT_ID
      ])
    }
  )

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
      runtime: {
        parts: {
          bots: {
            larkHost: multiHost
          }
        }
      } as unknown as LocalActionContext['runtime']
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
})
