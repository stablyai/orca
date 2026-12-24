// "Left this thread" resent after a failed send: only while the thread is still left.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { threadMuteSaves } from '../connector-cloud/connector-thread-mute-saves'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkReplyDrainer } from '../lark/lark-reply-drainer'
import { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from '../telegram/telegram-reply-drain'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import {
  installLeaveLines,
  leaveLines,
  THREAD_LEFT_LINE
} from './external-conversation-leave-lines'
import { leaveLineReplyId } from './external-conversation-leave-line-rows'
import { writeLink } from './external-conversation-links'
import { localLeaveLineJournalDeps } from './local-connector-replies'

const BOT_ID = '800101'
const TOKEN = `${BOT_ID}:TEST_ONLY_scout_${'a'.repeat(20)}`
const APP = 'cli_a1b2c3d4e5f60001'
const FIRST_LEAVE = 7001
const SECOND_LEAVE = 7002

let cleanups: (() => unknown)[] = []
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-leave-resend-'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  installLeaveLines(null)
  for (const run of cleanups.splice(0)) {
    await run()
  }
  cleanups = []
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function outbox() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal & { unsentAnswer: () => Promise<boolean> } = {
    read: async () => [...rows],
    readOwed: async (_account, after) => rows.filter((row) => !after || row.deliveryId > after),
    fillOutcomes: async () => false,
    // The rows here carry no turn, which the real probe counts as unsent for any turn.
    unsentAnswer: async () => rows.length > 0,
    enqueueFilled: async ({ prose, filledAt, turnStartedAt, ...row }) => {
      if (!rows.some((each) => each.deliveryId === row.deliveryId)) {
        rows.push({
          ...row,
          epoch: '',
          messageId: '',
          queued: false,
          fill: {
            answerDeliveryId: row.deliveryId,
            outcome: 'answered',
            prose,
            filledAt,
            ...(turnStartedAt === undefined ? {} : { turnStartedAt })
          }
        })
      }
      return true
    },
    sent: async (keys) => {
      const gone = new Set(keys.map((key) => key.deliveryId))
      rows.splice(0, rows.length, ...rows.filter((row) => !gone.has(row.deliveryId)))
    }
  }
  return { rows, journal }
}

/** Each connector's real drain against its fake server; `failNext` refuses one send for now. */
const CONNECTORS = {
  telegram: async (journal: ConnectorReplyJournal) => {
    const fake = new FakeTelegramServer()
    const apiBaseUrl = await fake.start()
    cleanups.push(() => fake.close())
    fake.registerBot(TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_bot'
    })
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
    const stateStore = new TelegramStateStore(join(testState.dir, 'telegram.json'))
    const progress = new TelegramAnswerProgress()
    return {
      externalId: `telegram:${BOT_ID}:-100777:topic:42`,
      failNext: () =>
        fake.injectNextError(TOKEN, 'sendMessage', {
          status: 502,
          errorCode: 502,
          description: 'Bad Gateway'
        }),
      drain: async () => {
        await drainTelegramOutboxForBot({
          journal,
          telegramBotId: BOT_ID,
          client,
          stateStore,
          getBot: () => null,
          finishSlot: async () => undefined,
          progress,
          now: Date.now
        })
      },
      posted: () =>
        fake.recordedCalls
          .filter((call) => call.method === 'sendMessage')
          .map((call) => String(call.body.text))
    }
  },
  lark: async (journal: ConnectorReplyJournal) => {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_test_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    cleanups.push(() => server.close())
    let failing = 0
    const fetchImpl: typeof fetch = async (url, init) => {
      if (new URL(String(url)).pathname.includes('/im/') && failing > 0) {
        failing -= 1
        return new Response(null, { status: 502 })
      }
      return fetch(url, init)
    }
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP,
      threadId: 'omt_1',
      rootMessageId: 'om_root',
      chatId: 'oc_1',
      botId: 'bot1'
    })
    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: 'lark',
      baseUrl: server.baseUrl,
      fetchImpl
    })
    const drainer = new LarkReplyDrainer({
      stateStore,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {},
      retryBaseMs: 60_000
    })
    cleanups.push(() => (drainer.stop(), stateStore.close()))
    return {
      externalId: `${APP}:omt_1`,
      failNext: () => {
        failing = 1
      },
      drain: () => drainer.drain(APP),
      posted: () => server.ops.filter((op) => op.kind === 'reply').map((op) => String(op.content))
    }
  }
}

describe.each(['telegram', 'lark'] as const)('a resent leave line on %s', (source) => {
  async function world() {
    const store = createStore()
    const group = store.createProjectGroup({
      name: 'Bots',
      parentPath: testState.dir,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    const folder = store.createFolderWorkspace({
      projectGroupId: group.id,
      folderPath: testState.dir
    })
    const { rows, journal } = outbox()
    const { externalId, failNext, drain, posted } = await CONNECTORS[source](journal)
    const key = { source, externalId }
    writeLink(
      store,
      { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null },
      {
        ...key,
        sessionId: 'chat-1',
        agent: 'claude',
        paneKey: 'pane-1',
        bot: { kind: 'bot', botId: 'bot1' },
        createdAt: 1
      }
    )
    const waits: (() => void)[] = []
    const lines = leaveLines({
      store,
      cloud: () => null,
      setTimer: (run) => void waits.push(run),
      ...localLeaveLineJournalDeps(
        undefined,
        () => journal,
        () => {},
        leaveLineReplyId
      )
    })
    installLeaveLines(lines)
    const mute = threadMuteSaves(store)
    return {
      rows,
      drain,
      lines: () => posted().filter((text) => text.includes(THREAD_LEFT_LINE)).length,
      rejoin: () => mute(key, false),
      leave: async (turnId: number) => {
        await mute(key, true, turnId)
        lines.post({ ...key, sessionId: 'chat-1' }, turnId)
      },
      failNext,
      waits
    }
  }

  async function leftWithFailedSend() {
    const w = await world()
    w.failNext()
    await w.leave(FIRST_LEAVE)
    await vi.waitFor(() => expect(w.rows).toHaveLength(1))
    await w.drain()
    expect(w.rows).toHaveLength(1)
    return { ...w, sentBefore: w.lines() }
  }

  it('still posts once the send works, while the thread is left', async () => {
    const w = await leftWithFailedSend()
    await w.drain()
    expect(w.lines() - w.sentBefore).toBe(1)
    expect(w.rows).toEqual([])
  })

  it('is dropped once someone brought the bot back', async () => {
    const w = await leftWithFailedSend()
    await w.rejoin()
    await w.drain()
    expect(w.lines() - w.sentBefore).toBe(0)
    expect(w.rows).toEqual([])
  })

  it('posts one line, not two, when the bot came back and left again', async () => {
    const w = await leftWithFailedSend()
    await w.rejoin()
    await w.leave(SECOND_LEAVE)
    // The second leave's line waits for the first's row to go.
    await vi.waitFor(() => expect(w.waits).toHaveLength(1))
    const [first] = w.rows
    await w.drain()
    w.waits.splice(0).forEach((retry) => retry())
    await vi.waitFor(() => expect(w.rows).toHaveLength(1))
    expect(w.rows[0]!.deliveryId).not.toBe(first!.deliveryId)
    await w.drain()
    expect(w.lines() - w.sentBefore).toBe(1)
    expect(w.rows).toEqual([])
  })
})
