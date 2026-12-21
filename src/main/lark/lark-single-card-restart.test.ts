import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, vi, expect } from 'vitest'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkStateStore } from './lark-state-store'
import type { LarkRestClient } from './lark-rest-client'
import { larkConversationExternalId } from './lark-message-text'
const APP = 'cli_test'
it('reserves each original mention once across restart and ignores invalid senders', async () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  const dir = mkdtempSync(join(tmpdir(), 'single-card-'))
  const path = join(dir, 'state.json')
  const raw = {
    patchCardMessage: vi.fn(async (_id: string, _card: unknown) => {}),
    sendMessage: vi.fn(),
    replyMessage: vi.fn(),
    deleteMessage: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The restarted drainer only patches cards and the spies also detect sends and recalls.
  const client = raw as unknown as LarkRestClient
  try {
    const first = new LarkStateStore(path)
    await first.load()
    first.upsertThread({
      appId: APP,
      threadId: 'omt_a',
      rootMessageId: 'om_root',
      chatId: 'oc_group',
      botId: 'bot-1',
      now: 1
    })
    for (const [id, asker] of [
      ['a', 'ou_first'],
      ['b', 'ou_second'],
      ['c', 'all'],
      ['d', 'ou_progress']
    ]) {
      first.upsertPendingStatusCard({
        appId: APP,
        externalId: larkConversationExternalId(APP, 'omt_a'),
        messageId: `om_${id}`,
        createdAt: 1,
        deliveryIds: [`in_${id}`],
        singleCard: true,
        ...(id === 'd'
          ? { singleCardReplies: [{ id, ids: [id], root: id, text: 'Handed off' }] }
          : { singleCardRoot: id }),
        singleCardAsker: asker,
        patchConfirmed: true,
        patchedAnswerDeliveryId: id
      })
    }
    // 填满卡片和话题缓存，已确认的交接仍须在重启后恢复。
    for (let i = 0; i < 1000; i++) {
      first.upsertThread({
        appId: APP,
        threadId: `topic${i}`,
        rootMessageId: `root${i}`,
        chatId: 'oc_group',
        botId: 'bot-1',
        now: i + 2
      })
      if (i < 500) {
        first.upsertPendingStatusCard({
          appId: APP,
          externalId: 'other',
          messageId: `card${i}`,
          createdAt: i + 2,
          deliveryIds: ['other']
        })
      }
    }
    await first.flush()
    first.close()
    // 模拟旧版本载入并重写 v1 文件，不能让它扫描并撤回已交接卡。
    const legacy = readFileSync(path, 'utf8')
    expect(legacy).not.toContain('"om_d"')
    expect(legacy).not.toContain('"om_a"')
    const stale = JSON.parse(legacy.replace('"threadId":"omt_a"', '"threadId":"new_thread"'))
    // 转派已写入，主快照还留着同一张旧进度卡。
    stale.pendingStatusCards.push({
      appId: APP,
      externalId: larkConversationExternalId(APP, 'omt_a'),
      messageId: 'om_a',
      createdAt: 1,
      deliveryIds: ['in_a'],
      singleCard: true
    })
    writeFileSync(path, JSON.stringify(stale))
    for (let run = 0; run < 2; run++) {
      const store = new LarkStateStore(path)
      await store.load()
      const drainer = new LarkReplyDrainer({
        stateStore: store,
        getClient: () => client,
        listConnectedAppIds: () => [APP],
        getBotNameForApp: () => 'Scout',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The empty owed list ends the drain before any journal mutation.
        replyJournal: () => ({ readOwed: async () => [] }) as never,
        replyInThreadDisabled: new Set(),
        recallStatusCard: async () => {},
        getSingleCardBotId: () => 'bot-1',
        readSingleCardProgress: async (_id, root, follow) => {
          await follow!.update('In progress', false)
          if (root !== 'd') {
            await follow!.update('Completed', true)
            await follow!.update('Completed', true)
            follow!.controller.abort('settled')
          }
          return []
        }
      })
      await drainer.drain(APP)
      await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(7))
      expect(raw.replyMessage).not.toHaveBeenCalled()
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      expect(store.getPendingStatusCard(APP, 'om_d')?.singleCardReplies?.[0]).toMatchObject({
        root: 'd',
        text: 'In progress'
      })
      await store.flush()
      drainer.stop()
      store.close()
    }
    const mentions = raw.patchCardMessage.mock.calls.filter((call) =>
      JSON.stringify(call).includes('<at id=')
    )
    expect(mentions).toHaveLength(2)
    for (const [id, asker] of [
      ['om_a', 'ou_first'],
      ['om_b', 'ou_second']
    ]) {
      expect(JSON.stringify(mentions.find(([key]) => key === id))).toContain(`<at id=${asker}>`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
    vi.unstubAllEnvs()
  }
})
