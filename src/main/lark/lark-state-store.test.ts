import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LARK_SEEN_MESSAGE_TTL_MS, LarkStateStore } from './lark-state-store'
import { openOrReuseLarkGroupContainer } from './lark-group-container'
import {
  findGroupThreadForEvent,
  persistOpenedGroupThread,
  resolveLarkGroupThread
} from './lark-group-reply-mode'
import { makeTestBot } from './__tests__/lark-test-bot'

describe('LarkStateStore', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function makeStore(): LarkStateStore {
    const store = new LarkStateStore(':memory:')
    stores.push(store)
    return store
  }

  it('deduplicates message_id per appId within the 7-day TTL and accepts after expiry', () => {
    const store = makeStore()
    const t0 = 1_700_000_000_000

    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBeUndefined()
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0)).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(t0)
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + 5_000)).toBe(false)
    // Different app sees the same message id independently.
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60002', 'om_1', t0 + 5_000)).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(t0)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60002')).toBe(t0 + 5_000)
    // Past 7-day TTL, same message id is accepted again.
    expect(
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', t0 + LARK_SEEN_MESSAGE_TTL_MS + 1)
    ).toBe(true)
    expect(store.getLastInboundMessageAt('cli_a1b2c3d4e5f60001')).toBe(
      t0 + LARK_SEEN_MESSAGE_TTL_MS + 1
    )
  })

  it('purges only the target app state on disconnect or bot deletion', () => {
    const store = makeStore()

    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60001',
      threadId: 'omt_1',
      rootMessageId: 'om_1',
      chatId: 'oc_1',
      botId: 'bot-scout'
    })
    store.upsertThread({
      appId: 'cli_a1b2c3d4e5f60002',
      threadId: 'omt_2',
      rootMessageId: 'om_2',
      chatId: 'oc_2',
      botId: 'bot-pip'
    })
    store.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_1', 'Ada')
    store.recordSeenPerson('cli_a1b2c3d4e5f60002', 'ou_2', 'Lin')
    store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')

    store.purgeApp('cli_a1b2c3d4e5f60001')

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([])
    expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_m1')).toBe(true)

    expect(store.listThreadsForApp('cli_a1b2c3d4e5f60002')).toHaveLength(1)
    expect(store.listSeenPeople('cli_a1b2c3d4e5f60002')).toHaveLength(1)
  })

  it('keeps a corrupt or newer-version state file as a backup instead of overwriting it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    try {
      const cases = [
        ['corrupt', '{"version":1,"threads":'],
        ['newer', '{"version":2,"threads":[],"seenPeople":[],"seenMessages":[],"future":true}']
      ] as const
      for (const [reason, content] of cases) {
        const filePath = join(dir, `${reason}.json`)
        await writeFile(filePath, content, 'utf8')
        const store = new LarkStateStore(filePath)
        stores.push(store)
        await store.load()
        expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', 1_700_000_000_000)).toBe(true)
        await store.flush()
        expect(await readFile(`${filePath}.${reason}.bak`, 'utf8')).toBe(content)
        expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 1 })
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('writes nothing over a state file it could not read', async () => {
    // A directory at the path: the read fails with something other than "missing".
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    try {
      const store = new LarkStateStore(dir)
      stores.push(store)
      await store.load()
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_1', 1_700_000_000_000)
      await store.flush()
      await expect(readFile(dir, 'utf8')).rejects.toMatchObject({ code: 'EISDIR' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists threads, seen people, and message dedup across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      const first = new LarkStateStore(filePath)
      stores.push(first)
      await first.load()
      first.upsertThread({
        appId: 'cli_a1b2c3d4e5f60001',
        threadId: 'omt_1',
        rootMessageId: 'om_root_1',
        chatId: 'oc_1',
        botId: 'bot-scout',
        now: 1_700_000_000_000
      })
      first.upsertThread({
        appId: 'cli_a1b2c3d4e5f60001',
        threadId: 'om_main_1',
        rootMessageId: 'om_main_1',
        chatId: 'oc_1',
        botId: 'bot-scout',
        replyMode: 'main_chat',
        now: 1_700_000_000_050
      })
      first.recordSeenPerson('cli_a1b2c3d4e5f60001', 'ou_maya', 'Maya Lin', 1_700_000_000_100)
      expect(first.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_dup', 1_700_000_000_200)).toBe(true)
      await first.flush()

      const reopened = new LarkStateStore(filePath)
      stores.push(reopened)
      await reopened.load()
      expect(reopened.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_1' })).toMatchObject({
        botId: 'bot-scout',
        rootMessageId: 'om_root_1'
      })
      expect(
        reopened.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_1' })?.replyMode
      ).toBeUndefined()
      expect(reopened.findThread('cli_a1b2c3d4e5f60001', { threadId: 'om_main_1' })).toMatchObject({
        botId: 'bot-scout',
        rootMessageId: 'om_main_1',
        replyMode: 'main_chat'
      })
      expect(reopened.listSeenPeople('cli_a1b2c3d4e5f60001')).toEqual([
        {
          appId: 'cli_a1b2c3d4e5f60001',
          openId: 'ou_maya',
          name: 'Maya Lin',
          lastSeenAt: 1_700_000_000_100
        }
      ])
      expect(reopened.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_dup', 1_700_000_001_000)).toBe(
        false
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists the 100th accepted message and writes after a load that raced a mutation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      const store = new LarkStateStore(filePath, { persistDebounceMs: 5 })
      stores.push(store)
      const loading = store.load()
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_early', 1_700_000_000_000)
      await loading
      for (let i = 1; i < 99; i += 1) {
        store.markMessageSeen('cli_a1b2c3d4e5f60001', `om_${i}`, 1_700_000_000_000)
      }
      await store.flush()
      await rm(filePath)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_last', 1_700_000_000_000)
      vi.advanceTimersByTime(5)
      vi.useRealTimers()
      await store.flush()
      expect(await readFile(filePath, 'utf8')).toContain('om_last')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('loads a pre-existing v1 state file without pendingStatusCards and tracks cards afterward', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-old-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      await writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          threads: [
            {
              appId: 'cli_a1b2c3d4e5f60001',
              threadId: 'omt_old_1',
              rootMessageId: 'om_root_old_1',
              chatId: 'oc_group_old',
              botId: 'bot-scout',
              createdAt: 100,
              updatedAt: 200
            }
          ],
          seenPeople: [
            { appId: 'cli_a1b2c3d4e5f60001', openId: 'ou_old', name: 'Nora', lastSeenAt: 300 }
          ],
          seenMessages: [
            { appId: 'cli_a1b2c3d4e5f60001', messageId: 'om_seen_old', seenAt: 1_700_000_000_000 }
          ]
        }),
        'utf8'
      )

      const store = new LarkStateStore(filePath)
      stores.push(store)
      await store.load()

      expect(store.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_old_1' })).toMatchObject({
        rootMessageId: 'om_root_old_1'
      })
      expect(store.listSeenPeople('cli_a1b2c3d4e5f60001')).toHaveLength(1)
      expect(store.markMessageSeen('cli_a1b2c3d4e5f60001', 'om_seen_old', 1_700_000_001_000)).toBe(
        false
      )
      expect(store.listPendingStatusCards('cli_a1b2c3d4e5f60001')).toEqual([])

      store.upsertPendingStatusCard({
        appId: 'cli_a1b2c3d4e5f60001',
        externalId: 'cli_a1b2c3d4e5f60001:oc_dm_old',
        messageId: 'om_card_1',
        deliveryIds: ['om_msg_1'],
        createdAt: 1_700_000_002_000
      })
      await store.flush()

      const reopened = new LarkStateStore(filePath)
      stores.push(reopened)
      await reopened.load()
      expect(reopened.listPendingStatusCards('cli_a1b2c3d4e5f60001')).toEqual([
        {
          appId: 'cli_a1b2c3d4e5f60001',
          externalId: 'cli_a1b2c3d4e5f60001:oc_dm_old',
          messageId: 'om_card_1',
          deliveryIds: ['om_msg_1'],
          createdAt: 1_700_000_002_000
        }
      ])
      expect(reopened.removePendingStatusCard('cli_a1b2c3d4e5f60001', 'om_card_1')).toBe(true)
      expect(reopened.removePendingStatusCard('cli_a1b2c3d4e5f60001', 'om_card_1')).toBe(false)
      // Downgrade: removing the last pending card omits the optional field while keeping version 1.
      await reopened.flush()
      const afterRemove: unknown = JSON.parse(await readFile(filePath, 'utf8'))
      expect(afterRemove).toMatchObject({ version: 1 })
      expect(afterRemove).not.toHaveProperty('pendingStatusCards')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists >64 main-chat replyMessageIds in version-1 snapshots and resolves early and late IDs across reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lark-state-replies-'))
    try {
      const filePath = join(dir, 'state.json')
      const store = new LarkStateStore(filePath)
      stores.push(store)
      await store.load()
      store.upsertThread({
        appId: 'cli_a1b2c3d4e5f60001',
        threadId: 'om_mention_1',
        rootMessageId: 'om_mention_1',
        chatId: 'oc_group_1',
        botId: 'bot-scout',
        replyMode: 'main_chat',
        now: 1_700_000_000_000
      })
      for (let i = 1; i <= 80; i += 1) {
        store.recordThreadReplyMessage(
          'cli_a1b2c3d4e5f60001',
          'om_mention_1',
          `om_bot_card_${i}`,
          1_700_000_000_000 + i
        )
      }
      await store.flush()
      expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 1 })

      const reloaded = new LarkStateStore(filePath)
      stores.push(reloaded)
      await reloaded.load()
      expect(
        reloaded.findThread('cli_a1b2c3d4e5f60001', { replyMessageId: 'om_bot_card_1' })
      ).toMatchObject({
        threadId: 'om_mention_1',
        replyMode: 'main_chat'
      })
      expect(
        reloaded.findThread('cli_a1b2c3d4e5f60001', { replyMessageId: 'om_bot_card_80' })
      ).toMatchObject({
        threadId: 'om_mention_1',
        replyMode: 'main_chat'
      })
      expect(
        reloaded.findThread('cli_a1b2c3d4e5f60001', { replyMessageId: 'om_mention_1' })
      ).toMatchObject({
        threadId: 'om_mention_1'
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('degrades to thread mode and preserves messageId target if Lark returns an omt_* threadId for a main_chat reply', async () => {
    const store = makeStore()
    const bot = makeTestBot({ id: 'bot-race', name: 'RaceBot', larkGroupReplyMode: 'main_chat' })
    const client = {
      replyMessage: vi.fn(async () => ({ messageId: 'om_card_race', threadId: 'omt_race_1' })),
      patchCardMessage: vi.fn(async () => undefined)
    }
    const opened = await openOrReuseLarkGroupContainer({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal mock client for openLarkGroupThread.
      client: client as never,
      routed: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal app credential for container test.
        app: { appId: 'cli_a1b2c3d4e5f60001', botId: bot.id, botOpenId: 'ou_bot_race' } as never,
        bot,
        event: {
          appId: 'cli_a1b2c3d4e5f60001',
          messageId: 'om_race_mention',
          chatId: 'oc_grp_race',
          chatType: 'group',
          msgType: 'text',
          content: '{}',
          senderOpenId: 'ou_owner',
          senderType: 'user',
          mentions: []
        },
        text: 'hello',
        role: 'owner',
        isGroup: true,
        teammateContext: []
      },
      stateStore: store,
      replyInThreadDisabled: new Set(),
      now: 1_700_000_000_000
    })
    expect(opened.containerId).toBe('omt_race_1')
    expect(opened.replyMode).toBe('thread')
    expect(opened.replyToMessageId).toBe('om_race_mention')
    expect(store.findThread('cli_a1b2c3d4e5f60001', { threadId: 'omt_race_1' })?.replyMode).toBe(
      'thread'
    )
  })

  it('roots unopened over-quota thread openings at the asking message and ignores unthreaded quotes until a topic arrives', () => {
    const store = makeStore()
    const appId = 'cli_a1b2c3d4e5f60001'
    persistOpenedGroupThread({
      stateStore: store,
      appId,
      botId: 'bot-quota',
      chatId: 'oc_grp_quota',
      messageId: 'om_over',
      eventRootId: 'om_quoted',
      requestedMode: 'thread',
      openedThreadId: 'om_over',
      openedStatusId: undefined,
      now: 1_700_000_000_000
    })
    const stored = store.findThread(appId, { threadId: 'om_over' })
    expect(stored?.rootMessageId).toBe('om_over')

    const asideEvent = { parentId: 'om_over', rootId: 'om_over' }
    expect(findGroupThreadForEvent(store, appId, asideEvent)).toBeNull()
    expect(resolveLarkGroupThread({ stateStore: store }, appId, asideEvent, stored)).toBeNull()

    const mintedReply = { threadId: 'omt_minted', rootId: 'om_over' }
    expect(findGroupThreadForEvent(store, appId, mintedReply)?.threadId).toBe('om_over')
    expect(
      resolveLarkGroupThread({ stateStore: store }, appId, mintedReply, stored)?.threadId
    ).toBe('om_over')
  })
})
