// Which Feishu/Lark groups a run may read, by who asked.
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { larkChatActions } from './lark-actions'
import { clearLarkChatMembers } from './lark-chat-members'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_test_app'
const CHAT_ID = 'oc_group_1'
const BOT = makeTestBot({
  larkApps: [
    {
      appId: APP_ID,
      region: 'lark',
      tenantName: 'Acme',
      botName: 'Scout',
      ownerOpenId: 'ou_olive'
    }
  ]
})

describe('Reading a group for someone who may only ask', () => {
  const OTHER = 'oc_other'
  const DM = 'oc_dm_dana'
  const dana = {
    kind: 'person' as const,
    source: 'lark' as const,
    userId: 'ou_dana',
    workspaceId: APP_ID,
    role: 'member' as const
  }
  type Asker = typeof dana | { kind: 'owner' } | { kind: 'unknown' }

  /** A run `asker` started from `wokenIn`; Dana is only in CHAT_ID. */
  function runOf(asker: Asker, wokenIn: string | null, memberList?: () => Promise<never>) {
    clearLarkChatMembers()
    invalidateLarkDirectory(APP_ID)
    const stateStore = new LarkStateStore(':memory:')
    onTestFinished(() => stateStore.close())
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_woke',
      rootMessageId: 'om_root_woke',
      chatId: CHAT_ID,
      botId: BOT.id
    })
    const client = {
      authedGet: vi.fn(async (path: string) => ({
        data: { chat_mode: path.includes('oc_dm') ? 'p2p' : 'topic' }
      })),
      listChatMembers: vi.fn(
        memberList ??
          (async (chatId: string) => ({
            items: [
              { openId: 'ou_olive', name: 'Olive' },
              ...(chatId === OTHER ? [] : [{ openId: 'ou_dana', name: 'Dana' }])
            ],
            hasMore: false
          }))
      ),
      getMessage: vi.fn(async (messageId: string) => [
        {
          messageId,
          chatId: messageId === 'om_other' ? OTHER : CHAT_ID,
          ...(messageId === 'om_woke' ? { threadId: 'omt_woke' } : {}),
          msgType: 'text',
          senderId: 'ou_olive',
          senderType: 'user',
          bodyContent: '{}'
        }
      ]),
      listMessages: vi.fn(async ({ containerId }: { containerId: string }) => ({
        items: [
          {
            messageId: 'om_1',
            // `omt_other` is a topic of OTHER.
            chatId: containerId === 'omt_other' ? OTHER : containerId,
            msgType: 'text',
            createTime: '1700000001000',
            senderId: 'ou_olive',
            senderType: 'user',
            bodyContent: JSON.stringify({ text: 'picnic at noon' })
          }
        ],
        hasMore: false
      }))
    }
    const larkHost = {
      stateStore,
      getRestClient: () => client,
      listAppStates: async () => [
        { appId: APP_ID, botOpenId: 'ou_bot_self', groupMsgStatus: 'active' }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a read uses.
    const context = {
      bot: BOT,
      runtime: { parts: { bots: { larkHost } } },
      wakingTarget: wokenIn && {
        key: { source: 'lark', externalId: `${APP_ID}:${wokenIn}` }
      },
      readIsFor: async () => asker
    } as unknown as LocalActionContext
    const read = async (ref: string, args = {}) => {
      const answer = await larkChatActions.act(
        { verb: 'read', ref: `lark:${APP_ID}:${ref}`, args },
        context
      )
      return answer.ok ? 'read' : answer.refusal
    }
    return { client, read }
  }

  it('reads only groups they are in and the conversation they asked in', async () => {
    const { read } = runOf(dana, DM)
    expect(await read(OTHER)).toBe('not_reachable')
    expect(await read(`${OTHER}:omt_other`)).toBe('not_reachable')
    expect(await read(`${CHAT_ID}:omt_other`)).toBe('not_reachable')
    expect(await read(`${DM}:omt_other`)).toBe('not_reachable')
    expect(await read(`${OTHER}::om_other`, { download: 'file_1' })).toBe('not_reachable')
    expect(await read(CHAT_ID)).toBe('read')
    expect(await read(DM)).toBe('read')
  })

  it('never reads a direct message into a group, or another app for them', async () => {
    const { read } = runOf(dana, 'omt_woke')
    expect(await read(DM)).toBe('not_reachable')
    const elsewhere = runOf({ ...dana, workspaceId: 'cli_other' }, null)
    expect(await elsewhere.read(CHAT_ID)).toBe('not_reachable')
    const nobody = runOf({ kind: 'unknown' }, DM)
    expect(await nobody.read(CHAT_ID)).toBe('not_reachable')
    expect(await nobody.read(DM)).toBe('read')
  })

  it('refuses only people who may just ask when the member list is unavailable', async () => {
    const down = () => Promise.reject(new Error('offline'))
    expect(await runOf(dana, DM, down).read(OTHER)).toBe('unavailable')
    const inTopic = runOf(dana, 'omt_woke', down)
    const download = { download: 'file_1' }
    // `not_found`: the read was allowed, and the message holds no such file.
    expect(await inTopic.read(`${CHAT_ID}:omt_woke:om_woke`, download)).toBe('not_found')
    expect(await inTopic.read(`${CHAT_ID}:omt_woke:om_top`, download)).toBe('unavailable')
    expect(await inTopic.read(`${OTHER}:omt_woke:om_other`, download)).toBe('unavailable')
    expect(await runOf({ kind: 'owner' }, DM, down).read(OTHER)).toBe('read')
  })

  it('says it cannot tell when Lark cuts the member list short', async () => {
    const { read, client } = runOf(dana, DM)
    const cutShort = { items: [], hasMore: true, pageToken: 'again' }
    client.listChatMembers.mockResolvedValue(cutShort)
    expect(await read(OTHER)).toBe('unavailable')
    expect(client.listChatMembers).toHaveBeenCalledTimes(2)
  })
})
