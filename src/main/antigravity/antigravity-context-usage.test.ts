import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { acpUsedEstimate } from '../acp/timeline/acp-context-usage'
import { openStopJournal } from '../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import SyncDatabase from '../sqlite/sync-database'
import { antigravityContextUsageResolver } from './antigravity-context-usage'

vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }))
vi.mock('../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async () => {
  const { readAntigravityContext } =
    await import('../foreign-sqlite-readers/readers/antigravity-context')
  return { readAntigravityContext: async (path: string) => readAntigravityContext(path) }
})

it('joins only the latest complete generation to its ACP total, including cache and output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-usage-'))
  const conversations = join(dir, 'slot', 'conversations')
  mkdirSync(conversations, { recursive: true })
  const db = new SyncDatabase(join(conversations, 'chat.db'))
  try {
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)')
    // Synthetic agy generation. Usage = 50 + 5 + 10 + 35, estimate = 125.
    // The unrelated negative int64 in field 9 must not obscure its following budget.
    const row = Buffer.from(
      '0a1f220810321805200a28234a1310ffffffffffffffffff015206087d2080a01f',
      'hex'
    )
    const insert = db.prepare('INSERT INTO gen_metadata(data) VALUES (?)')
    insert.run(row)
    const resolve = antigravityContextUsageResolver({
      launch: { args: ['--gemini-dir', dir, '--app-data-dir=slot'], env: {} },
      providerSessionId: 'chat',
      currentModel: () => 'gemini-4-neon-xhigh'
    })
    const measure = (tokens: number) =>
      resolve({ window: { tokens: 1_048_576, capturedAt: 4 }, used: acpUsedEstimate(tokens, 4) })
    const signal = new AbortController().signal
    expect(await measure(100).refine?.(signal)).toMatchObject({
      used: { usage: { inputTokens: 125 }, capturedAt: 4 },
      window: { tokens: 512_000 }
    })
    const newer = measure(101)
    expect(await newer.refine?.(signal)).toBeUndefined()
    expect(newer.live).toMatchObject({
      used: { usage: { inputTokens: 101 } },
      window: { tokens: 512_000 }
    })
    insert.run(row.subarray(0, -1))
    expect(await measure(100).refine?.(signal)).toBeUndefined()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('never replaces a newer journal reading with an older step that finished reading last', async () => {
  const journal = openStopJournal({ transitions: true })
  const first = Promise.withResolvers<number>()
  const second = Promise.withResolvers<number>()
  const lane = new AcpStructuredLane({
    sessionId: 'chat-1',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'gen',
    providerSessionId: 'chat',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    sink: { tryAppendTransition: journal.sink.tryAppendTransition! },
    logger: { warn: () => {}, error: () => {} },
    onInputAccepted: () => {},
    onFailed: (message) => {
      throw new Error(message)
    },
    contextUsageResolver: (live) => ({
      live,
      refine: async () => {
        const at = live.used?.capturedAt
        const tokens = await (at === 2 ? first : second).promise
        return { used: acpUsedEstimate(tokens, at ?? 0) }
      }
    })
  })
  try {
    lane.apply([{ type: 'turn.open', turn: 'ask', at: 1 }])
    for (const at of [2, 3]) {
      lane.apply([{ type: 'context.usage', usage: { used: acpUsedEstimate(100, at) } }])
    }
    second.resolve(104)
    await second.promise
    first.resolve(103)
    await first.promise
    await Promise.resolve()
    expect(readAgentJournalTurn(journal.items()[0].body)?.contextUsage?.used).toMatchObject({
      capturedAt: 3,
      usage: { inputTokens: 104 }
    })
  } finally {
    lane.dispose()
    journal.close()
  }
})
