import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { readBotTurnPromptCache } from '../../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-reads'
import { readThroughReaderEntry } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-test-fixture'
import { recordChatResponseUsage } from '../../usage/agent-window/chat-response-usage-ledger'
import { writeBotTurnUsage } from '../../runtime/orchestration/db/bot-turn-usage/bot-turn-usage-store'
import { unavailableAgentUsage } from '../../usage/agent-window/agent-window-usage'
import { botSessionHooks } from './bot-turn-ended'
import { recordBotTurnUsage } from './bot-turn-usage-recorder'

vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({
    readAgentSessionRecordStore: vi.fn()
  })
)
vi.mock('../chats/bot-session-tabs', () => ({ botOfSession: () => ({ id: 'bot-1' }) }))

let dir: string
let stopReading: () => void
const dbs: OrchestrationDb[] = []
function openDb(): OrchestrationDb {
  const db = new OrchestrationDb(path.join(dir, `orchestration-${dbs.length}.db`))
  dbs.push(db)
  return db
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'orca-bot-turn-usage-'))
  stopReading = readThroughReaderEntry()
})
afterEach(() => {
  vi.useRealTimers()
  stopReading()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('bot chat turn usage', () => {
  it("counts a chat's first turn, and each later response in its own turn only", async () => {
    // After the ledger's start, whenever the suite runs.
    const start = Date.parse('2099-01-01T00:00:00Z')
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    const db = openDb()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only these.
    const runtime = {
      parts: {
        commands: { automations: { listRuns: () => [] } },
        bots: { records: { list: () => [] } },
        orchestration: { getOrchestrationDb: () => db }
      }
    } as unknown as OrcaRuntimeService
    const link = {
      linkId: 'link-1',
      handle: { nativeId: 'claude-session' },
      observedAt: start + 10
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only getRecord.
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'claude',
        createdAt: start,
        providerHandleChain: [{ ...link }]
      })
    } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
    const response = (read: number) => ({
      inputTokens: 5_000,
      cacheReadInputTokens: read,
      cacheCreationInputTokens: 45_000 - read,
      outputTokens: 10
    })

    recordChatResponseUsage('claude-session', start + 100, response(0))
    vi.setSystemTime(start + 1_000)
    await recordBotTurnUsage(runtime, 'chat-1', 'turn-1')
    recordChatResponseUsage('claude-session', start + 2_000, response(40_000))
    // The second turn moved the session's resume point, which restamps its link.
    link.observedAt = start + 2_500
    vi.setSystemTime(start + 3_000)
    await recordBotTurnUsage(runtime, 'chat-1', 'turn-2')

    const [bot] = readBotTurnPromptCache(db, { now: start + 3_000 }).byBot
    expect(bot.summary.first).toMatchObject({ runs: 1, cacheReadTokens: 0 })
    expect(bot.summary.resumed).toMatchObject({ runs: 1, cacheReadTokens: 40_000 })
    expect(bot.summary.unknownRuns).toBe(0)
  })

  it('records turns that end back to back in their ending order', async () => {
    const start = Date.parse('2099-01-01T00:00:00Z')
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    const db = openDb()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only these.
    const runtime = {
      parts: {
        commands: { automations: { listRuns: () => [] } },
        bots: { records: { list: () => [] } },
        orchestration: { getOrchestrationDb: () => db }
      }
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only getRecord.
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: () => ({
        sessionId: 'chat-2',
        provider: 'claude',
        createdAt: start,
        providerHandleChain: [
          { linkId: 'link-2', handle: { nativeId: 'claude-session-2' }, observedAt: start + 10 }
        ]
      })
    } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
    const response = {
      inputTokens: 100,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 1
    }

    recordChatResponseUsage('claude-session-2', start + 100, response)
    vi.setSystemTime(start + 1_000)
    const first = recordBotTurnUsage(runtime, 'chat-2', 'turn-a')
    recordChatResponseUsage('claude-session-2', start + 1_500, response)
    vi.setSystemTime(start + 2_000)
    const second = recordBotTurnUsage(runtime, 'chat-2', 'turn-b')
    await Promise.all([first, second])

    const [bot] = readBotTurnPromptCache(db, { now: start + 2_000 }).byBot
    expect(bot.summary.short).toMatchObject({ runs: 2, promptTokens: 200 })
    expect(bot.summary.unknownRuns).toBe(0)
  })

  it('keeps the provider a queued turn ran on after the chat switches', async () => {
    const start = Date.parse('2099-01-01T00:00:00Z')
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    const db = openDb()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only these.
    const runtime = {
      parts: {
        commands: { automations: { listRuns: () => [] } },
        bots: { records: { list: () => [] } },
        orchestration: { getOrchestrationDb: () => db }
      }
    } as unknown as OrcaRuntimeService
    const chatRecord = (provider: string, nativeId: string) => ({
      sessionId: 'chat-3',
      provider,
      createdAt: start,
      providerHandleChain: [
        { linkId: `link-${provider}`, handle: { nativeId }, observedAt: start + 10 }
      ]
    })
    const storeOf = (record: ReturnType<typeof chatRecord>) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only getRecord.
      ({ getRecord: () => record }) as unknown as ReturnType<typeof readAgentSessionRecordStore>
    vi.mocked(readAgentSessionRecordStore).mockReturnValue(
      storeOf(chatRecord('claude', 'claude-session-3'))
    )
    recordChatResponseUsage('claude-session-3', start + 100, {
      inputTokens: 100,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 1
    })
    vi.setSystemTime(start + 1_000)
    const turn = recordBotTurnUsage(runtime, 'chat-3', 'turn-switch')
    vi.mocked(readAgentSessionRecordStore).mockReturnValue(
      storeOf(chatRecord('codex', 'codex-session-3'))
    )
    await turn

    const [bot] = readBotTurnPromptCache(db, { now: start + 1_000 }).byBot
    expect(bot.summary.short).toMatchObject({ runs: 1, promptTokens: 100 })
    expect(bot.summary.unknownRuns).toBe(0)
  })

  /** A Claude chat of the bot whose session link was last observed at `observedAt`. */
  function claudeChat(db: OrchestrationDb, sessionId: string, observedAt: number) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only getRecord.
    vi.mocked(readAgentSessionRecordStore).mockReturnValue({
      getRecord: () => ({
        sessionId,
        provider: 'claude',
        createdAt: observedAt,
        providerHandleChain: [
          { linkId: `link-${sessionId}`, handle: { nativeId: `claude-${sessionId}` }, observedAt }
        ]
      })
    } as unknown as ReturnType<typeof readAgentSessionRecordStore>)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder reads only these.
    return {
      parts: {
        commands: { automations: { listRuns: () => [] } },
        bots: { records: { list: () => [] } },
        orchestration: { getOrchestrationDb: () => db }
      }
    } as unknown as OrcaRuntimeService
  }
  const response = {
    inputTokens: 5_000,
    cacheReadInputTokens: 40_000,
    cacheCreationInputTokens: 5_000,
    outputTokens: 10
  }

  it('counts a turn as resumed after a restart, though its resume point moved during it', async () => {
    const start = Date.parse('2099-01-01T00:00:00Z')
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    const db = openDb()
    // Only the row remembers the earlier turn; the link was restamped in this one.
    const runtime = claudeChat(db, 'chat-4', start + 2_500)
    writeBotTurnUsage(db, {
      sessionId: 'chat-4',
      turnId: 'turn-before',
      botId: 'bot-1',
      resumed: false,
      usage: {
        ...unavailableAgentUsage(start, 'claude', 'scan_failed', ''),
        providerSessionId: 'claude-chat-4'
      },
      endedAt: start + 1_000
    })
    recordChatResponseUsage('claude-chat-4', start + 2_000, response)
    vi.setSystemTime(start + 3_000)
    await recordBotTurnUsage(runtime, 'chat-4', 'turn-after')

    const [bot] = readBotTurnPromptCache(db, { now: start + 3_000 }).byBot
    expect(bot.summary.first.runs).toBe(0)
    expect(bot.summary.resumed).toMatchObject({ runs: 1, cacheReadTokens: 40_000 })
  })

  it('records a turn from its reply, once no waiting message can join it', async () => {
    const start = Date.parse('2099-01-01T00:00:00Z')
    vi.useFakeTimers({ now: start, toFake: ['Date'] })
    const db = openDb()
    const runtime = claudeChat(db, 'chat-5', start + 10)
    const { promise: placed, resolve: place } = Promise.withResolvers<void>()
    recordChatResponseUsage('claude-chat-5', start + 100, response)
    vi.setSystemTime(start + 1_000)
    // Its background work runs on, so a later turn may supersede it before `turnEnded` is told.
    botSessionHooks(runtime).turnReplied('chat-5', 'turn-held', placed)
    // The waiting message joined the turn, whose reply to it is this turn's too.
    recordChatResponseUsage('claude-chat-5', start + 2_000, response)
    vi.setSystemTime(start + 3_000)
    place()
    await vi.waitFor(() => {
      const [bot] = readBotTurnPromptCache(db, { now: start + 3_000 }).byBot
      expect(bot?.summary.first).toMatchObject({ runs: 1, cacheReadTokens: 80_000 })
    })
  })
})
