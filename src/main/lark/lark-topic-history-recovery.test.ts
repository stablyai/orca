import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { larkConversationExternalId } from './lark-message-text'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Feishu/Lark group topic context edge cases (watermark, member pagination, deleted-chat recovery)', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  const createHarness = (options?: Parameters<typeof createTopicHarness>[1]) =>
    createTopicHarness(tracker, options)

  it('never moves the topic watermark backward on out-of-order mentions', async () => {
    const ooo = (id: string, createTime: string, senderId: string, text: string, root = false) =>
      historyTextMsg({
        id,
        threadId: 'omt_ooo',
        ...(root ? {} : { rootId: 'om_ooo_root' }),
        createTime,
        senderId,
        senderType: 'user',
        text
      })
    const msgs = [
      ooo('om_ooo_root', '1700000000050', 'ou_member_sam', 'Topic root', true),
      ooo('om_ooo_100', '1700000000100', 'ou_owner_ada', '@_user_1 earlier mention'),
      ooo('om_ooo_150', '1700000000150', 'ou_member_sam', 'Between 100 and 200'),
      ooo('om_ooo_200', '1700000000200', 'ou_owner_ada', '@_user_1 newer mention')
    ]
    const { stateStore, fake, push } = await createHarness({ threadMessages: { omt_ooo: msgs } })

    // Arrive newer (200) first, then older (100) out of order.
    await push(APP_SCOUT, {
      id: 'om_ooo_200',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000200',
      text: '@_user_1 newer mention'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(stateStore.findThread(APP_SCOUT, { threadId: 'omt_ooo' })?.lastHandledCreateTime).toBe(
      '1700000000200'
    )

    await push(APP_SCOUT, {
      id: 'om_ooo_100',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000100',
      text: '@_user_1 earlier mention'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(stateStore.findThread(APP_SCOUT, { threadId: 'omt_ooo' })?.lastHandledCreateTime).toBe(
      '1700000000200'
    )

    msgs.push(
      ooo('om_ooo_250', '1700000000250', 'ou_member_sam', 'After 200 only'),
      ooo('om_ooo_300', '1700000000300', 'ou_owner_ada', '@_user_1 latest')
    )
    await push(APP_SCOUT, {
      id: 'om_ooo_300',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000300',
      text: '@_user_1 latest'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns[2]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'After 200 only' }
    ])
  })

  it('paginates chat member lookups via page_token to resolve names beyond page 1', async () => {
    const pagedMsgs = [
      historyTextMsg({
        id: 'om_pg_1',
        threadId: 'omt_pages',
        createTime: '1700000010000',
        senderId: 'ou_page2_cara',
        senderType: 'user',
        text: 'Found on page two'
      }),
      historyTextMsg({
        id: 'om_pg_2',
        threadId: 'omt_pages',
        rootId: 'om_pg_1',
        createTime: '1700000011000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 who wrote that?'
      })
    ]
    const hPaged = await createHarness({
      threadMessages: { omt_pages: pagedMsgs },
      chatMembersPageSize: 2,
      extraMembers: [{ openId: 'ou_page2_cara', name: 'Cara' }]
    })
    await hPaged.push(APP_SCOUT, {
      id: 'om_pg_2',
      threadId: 'omt_pages',
      rootId: 'om_pg_1',
      createTime: '1700000011000',
      text: '@_user_1 who wrote that?'
    })
    await vi.waitFor(() => expect(hPaged.fake.turns).toHaveLength(1))
    expect(hPaged.server.chatMemberRequests).toHaveLength(2)
    expect(hPaged.fake.turns[0]!.asker?.context).toEqual([
      { kind: 'no_access', userId: 'ou_page2_cara', name: 'Cara', text: 'Found on page two' }
    ])
    expect(connectorAskerPrompt('lark', hPaged.fake.turns[0]!.asker!).text).toContain(
      'from <@ou_page2_cara|Cara>'
    )
  })

  it('falls back to distinct sender IDs instead of someone when chat member lookup fails', async () => {
    const fallbackMsgs = [
      historyTextMsg({
        id: 'om_fb_1',
        threadId: 'omt_fallback',
        createTime: '1700000020000',
        senderId: 'ou_guest_one',
        senderType: 'user',
        text: 'First guest note'
      }),
      historyTextMsg({
        id: 'om_fb_2',
        threadId: 'omt_fallback',
        rootId: 'om_fb_1',
        createTime: '1700000021000',
        senderId: 'ou_guest_two',
        senderType: 'user',
        text: 'Second guest note'
      }),
      historyTextMsg({
        id: 'om_fb_3',
        threadId: 'omt_fallback',
        rootId: 'om_fb_1',
        createTime: '1700000022000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 summarize'
      })
    ]
    const hFail = await createHarness({
      threadMessages: { omt_fallback: fallbackMsgs },
      chatMembersError: { httpStatus: 429, code: 99991400, msg: 'rate limited' }
    })
    await hFail.push(APP_SCOUT, {
      id: 'om_fb_3',
      threadId: 'omt_fallback',
      rootId: 'om_fb_1',
      createTime: '1700000022000',
      text: '@_user_1 summarize'
    })
    await vi.waitFor(() => expect(hFail.fake.turns).toHaveLength(1))
    expect(hFail.server.chatMemberRequests).toEqual([{ appId: APP_SCOUT, chatId: 'oc_topic_grp' }])
    expect(hFail.fake.turns[0]!.asker?.context).toEqual([
      { kind: 'no_access', userId: 'ou_guest_one', name: 'ou_guest_one', text: 'First guest note' },
      { kind: 'no_access', userId: 'ou_guest_two', name: 'ou_guest_two', text: 'Second guest note' }
    ])
    const prompt = connectorAskerPrompt('lark', hFail.fake.turns[0]!.asker!).text
    expect(prompt).toContain('from <@ou_guest_one>')
    expect(prompt).toContain('from <@ou_guest_two>')
    expect(prompt).not.toContain('from someone,')
    expect(prompt).not.toContain('earlier in the thread, from someone')
  })

  it('reloads full topic context from root when a deleted native chat resets and starts a fresh chat', async () => {
    const msgs = Array.from({ length: 24 }, (_, idx) =>
      historyTextMsg({
        id: `om_g_${idx}`,
        threadId: 'omt_gone',
        ...(idx > 0 ? { rootId: 'om_g_0' } : {}),
        createTime: String(1_700_000_000_000 + idx * 1_000),
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: `topic line ${idx}`
      })
    )
    const { fake, push } = await createHarness({ threadMessages: { omt_gone: msgs } })

    // Turn 1 starts the chat and sets watermark at om_g_23.
    await push(APP_SCOUT, {
      id: 'om_g_23',
      threadId: 'omt_gone',
      rootId: 'om_g_0',
      createTime: String(1_700_000_023_000),
      text: '@_user_1 initial ask'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(fake.turns[0]!.kind).toBe('start')

    // Native chat is deleted while its link remains until send returns chat_gone.
    fake.gone.add(larkConversationExternalId(APP_SCOUT, 'omt_gone'))
    msgs.push(
      historyTextMsg({
        id: 'om_g_24',
        threadId: 'omt_gone',
        rootId: 'om_g_0',
        createTime: String(1_700_000_024_000),
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: 'topic line 24'
      }),
      historyTextMsg({
        id: 'om_g_25',
        threadId: 'omt_gone',
        rootId: 'om_g_0',
        createTime: String(1_700_000_025_000),
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 pick up after chat deletion'
      })
    )
    await push(APP_SCOUT, {
      id: 'om_g_25',
      threadId: 'omt_gone',
      rootId: 'om_g_0',
      createTime: String(1_700_000_025_000),
      text: '@_user_1 pick up after chat deletion'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns[1]!.kind).toBe('send')
    expect(fake.turns[2]!.kind).toBe('start')
    const resetCtx = fake.turns[2]!.asker!.context
    expect(resetCtx).toHaveLength(21)
    expect(resetCtx[0]).toMatchObject({ kind: 'earlier', text: 'topic line 0' })
    expect(resetCtx[1]).toEqual({ kind: 'more' })
    expect(resetCtx[2]).toMatchObject({ kind: 'earlier', text: 'topic line 6' })
    expect(resetCtx[20]).toMatchObject({ kind: 'earlier', text: 'topic line 24' })

    // Next turn on the newly started chat resumes incremental reads from the new watermark.
    msgs.push(
      historyTextMsg({
        id: 'om_g_26',
        threadId: 'omt_gone',
        rootId: 'om_g_0',
        createTime: String(1_700_000_026_000),
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: 'only after reset'
      }),
      historyTextMsg({
        id: 'om_g_27',
        threadId: 'omt_gone',
        rootId: 'om_g_0',
        createTime: String(1_700_000_027_000),
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 follow up'
      })
    )
    await push(APP_SCOUT, {
      id: 'om_g_27',
      threadId: 'omt_gone',
      rootId: 'om_g_0',
      createTime: String(1_700_000_027_000),
      text: '@_user_1 follow up'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(4))
    expect(fake.turns[3]!.kind).toBe('send')
    expect(fake.turns[3]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'only after reset' }
    ])
  })

  it('clears the old watermark when history fails during deleted-chat replacement so recovery still includes earlier topic messages', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const msg = (id: string, createTime: string, senderId: string, text: string, root = false) =>
      historyTextMsg({
        id,
        threadId: 'omt_rec_fail',
        ...(root ? {} : { rootId: 'om_rf_0' }),
        createTime,
        senderId,
        senderType: 'user',
        text
      })
    const msgs = [
      msg('om_rf_0', '1700000000050', 'ou_member_sam', 'Original root problem', true),
      msg('om_rf_1', '1700000000100', 'ou_member_sam', 'Earlier detail before watermark'),
      msg('om_rf_2', '1700000000200', 'ou_owner_ada', '@_user_1 first turn')
    ]
    const { stateStore, fake, scoutCfg, push } = await createHarness({
      threadMessages: { omt_rec_fail: msgs }
    })

    // Turn 1 starts the initial native chat and sets watermark to 200.
    await push(APP_SCOUT, {
      id: 'om_rf_2',
      threadId: 'omt_rec_fail',
      rootId: 'om_rf_0',
      createTime: '1700000000200',
      text: '@_user_1 first turn'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_rec_fail' })?.lastHandledCreateTime
    ).toBe('1700000000200')

    // Native chat is deleted AND history read fails during the replacement turn.
    fake.gone.add(larkConversationExternalId(APP_SCOUT, 'omt_rec_fail'))
    scoutCfg.listMessagesError = { httpStatus: 500, code: 99999, msg: 'upstream down' }
    msgs.push(msg('om_rf_3', '1700000000300', 'ou_owner_ada', '@_user_1 recover now'))
    await push(APP_SCOUT, {
      id: 'om_rf_3',
      threadId: 'omt_rec_fail',
      rootId: 'om_rf_0',
      createTime: '1700000000300',
      text: '@_user_1 recover now'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns[1]!.kind).toBe('send')
    expect(fake.turns[2]!.kind).toBe('start')
    expect(fake.turns[2]!.asker?.context).toEqual([{ kind: 'unreadable' }])
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_rec_fail' })?.lastHandledCreateTime
    ).toBeUndefined()

    // History recovers before the next mention: the replacement chat must receive earlier messages from root.
    scoutCfg.listMessagesError = undefined
    msgs.push(
      msg('om_rf_4', '1700000000350', 'ou_member_sam', 'Follow-up after recovery'),
      msg('om_rf_5', '1700000000400', 'ou_owner_ada', '@_user_1 try again')
    )
    await push(APP_SCOUT, {
      id: 'om_rf_5',
      threadId: 'omt_rec_fail',
      rootId: 'om_rf_0',
      createTime: '1700000000400',
      text: '@_user_1 try again'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(4))
    expect(fake.turns[3]!.kind).toBe('send')
    expect(fake.turns[3]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Original root problem' },
      {
        kind: 'earlier',
        userId: 'ou_member_sam',
        name: 'Sam',
        text: 'Earlier detail before watermark'
      },
      { kind: 'earlier', userId: 'ou_owner_ada', name: 'Ada', text: '@_user_1 first turn' },
      { kind: 'earlier', userId: 'ou_owner_ada', name: 'Ada', text: '@_user_1 recover now' },
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Follow-up after recovery' }
    ])
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_rec_fail' })?.lastHandledCreateTime
    ).toBe('1700000000400')

    // Subsequent turn within the same replacement chat resumes incremental reads from 400.
    msgs.push(
      msg('om_rf_6', '1700000000450', 'ou_member_sam', 'Incremental only'),
      msg('om_rf_7', '1700000000500', 'ou_owner_ada', '@_user_1 latest check')
    )
    await push(APP_SCOUT, {
      id: 'om_rf_7',
      threadId: 'omt_rec_fail',
      rootId: 'om_rf_0',
      createTime: '1700000000500',
      text: '@_user_1 latest check'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(5))
    expect(fake.turns[4]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Incremental only' }
    ])
  })
})
