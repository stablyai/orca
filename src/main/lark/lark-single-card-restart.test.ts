import { mkdtempSync, rmSync } from 'node:fs'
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
        singleCardRoot: id,
        singleCardAsker: asker,
        patchConfirmed: true,
        patchedAnswerDeliveryId: id
      })
    }
    await first.flush()
    first.close()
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
