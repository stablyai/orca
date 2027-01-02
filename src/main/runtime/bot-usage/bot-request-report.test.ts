import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseCodexUsageFile } from '../../codex-usage/codex-rollout-file-parse'
import { CODEX_USAGE_SCHEMA_VERSION } from '../../codex-usage/codex-usage-provider'
import type { UsageDispatch } from '../orchestration/db/dispatch-context/bot-usage-links'
import type { JournalUsageTurn } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-usage-turns'
import { writeUsageSourceCache } from '../../usage/cache/usage-source-cache-file'
import { getUsageTimeZoneKey } from '../../usage/reporting/range-query/usage-calendar-range'
import { buildBotRequestReport, type UsageReportInput } from './bot-request-report'
import { readTurnMeasurements } from '../../usage/bot-requests/read-turn-measurements'

const day = '2026-10-12'
const timestamp = `${day}T12:00:00`
const start = Date.parse(timestamp)
const cacheFor = (dir: string) => ({
  path: join(dir, 'sources.json'),
  schemaVersion: CODEX_USAGE_SCHEMA_VERSION,
  worktreeFingerprint: null,
  timeZone: getUsageTimeZoneKey()
})

async function rollout(dir: string, session: string, events: [string, number][]) {
  const path = join(dir, `rollout-${session}.jsonl`)
  const lines: unknown[] = [
    { type: 'session_meta', payload: { id: session, cwd: '/private-sentinel' } }
  ]
  let total = 0
  for (const [id, tokens] of events) {
    lines.push({ type: 'turn_context', payload: { turn_id: id, model: 'gpt-5' } })
    total += tokens
    const receipt = {
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: total, total_tokens: total },
          last_token_usage: { input_tokens: tokens, total_tokens: tokens }
        }
      }
    }
    lines.push(receipt, receipt)
  }
  await writeFile(path, lines.map((line) => JSON.stringify(line)).join('\n'))
  return parseCodexUsageFile(path, () => null)
}

function turn(id: string, offset: number, fields: Partial<JournalUsageTurn>): JournalUsageTurn {
  return {
    id,
    providerTurnId: id,
    threadId: null,
    claudeKeys: [],
    opener: null,
    parent: null,
    automationId: null,
    runId: null,
    answeredRuns: [],
    dispatchId: null,
    mailIds: [],
    mixed: false,
    direct: null,
    startedAt: start + offset,
    endedAt: start + offset + 1,
    trigger: null,
    durationMs: null,
    approvalMs: null,
    queueMs: null,
    outcome: 'success',
    ...fields
  }
}

it('keeps replayed provider receipts and later sends out of a retried request and strips private identities', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-bot-requests-'))
  try {
    const sourceCache = cacheFor(dir)
    const sessionIds = ['private-sentinel-home', 'private-sentinel-worker']
    const sourceGeneration = 'original'
    await writeUsageSourceCache(
      sourceCache,
      [
        await rollout(dir, sessionIds[0]!, [
          ['start', 100],
          ['report', 10],
          ['later', 50]
        ]),
        await rollout(dir, sessionIds[1]!, [
          ['failed', 30],
          ['retry', 40]
        ])
      ],
      sourceGeneration
    )
    const query: Parameters<typeof readTurnMeasurements>[0] = {
      sourceCache,
      sourceGeneration,
      sessionIds,
      providerId: 'codex',
      from: day,
      through: day,
      daily: [[day, 230]]
    }
    const data = await readTurnMeasurements(query, () => {})
    const worker: UsageDispatch = {
      id: 'w1',
      creator: 'home',
      assignee: 'worker',
      turnSession: 'home',
      turnItem: 'start',
      retryOf: null,
      followUpOf: null,
      parent: null,
      item: null,
      mail: null,
      outcome: 'failed',
      startedAt: start + 2,
      endedAt: start + 3
    }
    const input: UsageReportInput = {
      bots: [{ id: 'private-sentinel-bot', name: 'Coordinator' }],
      from: day,
      through: day,
      truncated: false,
      owners: new Map([
        ['dispatch:w1', 'private-sentinel-bot'],
        ['dispatch:w2', 'private-sentinel-bot']
      ]),
      runs: new Map(),
      dispatches: new Map<string, UsageDispatch>([
        ['w1', worker],
        [
          'w2',
          {
            ...worker,
            id: 'w2',
            outcome: 'success',
            retryOf: 'w1',
            startedAt: start + 4,
            endedAt: start + 5
          }
        ]
      ]),
      mail: new Map([
        [
          'result',
          { dispatch: 'w2', senderTurn: null, requestMessageId: null, item: null, reply: false }
        ]
      ]),
      chats: [
        {
          sessionId: 'home',
          chatId: 'home',
          botId: 'private-sentinel-bot',
          maintenance: false,
          provider: 'codex',
          handles: [{ provider: 'codex', nativeId: sessionIds[0]! }],
          turns: [
            turn('start', 0, {
              trigger: 'scheduled',
              runId: 'private-sentinel-run',
              automationId: 'private-sentinel-job',
              answeredRuns: ['private-sentinel-run']
            }),
            turn('report', 6, { mailIds: ['result'] }),
            turn('later', 8, { direct: 'manual' })
          ]
        },
        {
          sessionId: 'worker',
          chatId: 'worker',
          botId: null,
          maintenance: false,
          provider: 'codex',
          handles: [{ provider: 'codex', nativeId: sessionIds[1]! }],
          turns: [
            turn('failed', 2, { outcome: 'failed', dispatchId: 'w1' }),
            turn('retry', 4, { dispatchId: 'w2' })
          ]
        }
      ],
      measurements: {
        codex: { ...data, enabled: true, observed: 230, scannedAt: start + 10 },
        claude: { enabled: false, scannedAt: null, observed: 0, rows: [], truncated: false }
      }
    }
    const report = buildBotRequestReport(input)
    const requestId = report.turns[0]!.requestId
    expect(requestId).toBeTruthy()
    expect(
      report.turns
        .filter((t) => t.requestId === requestId)
        .flatMap((t) => t.usage.map((u) => u.total))
    ).toEqual([100, 30, 40, 10])
    expect(report.turns.filter((t) => t.retry).map((t) => t.usage[0]?.total)).toEqual([40])
    expect(report.turns[4]?.usage[0]?.total).toBe(50)
    expect(report.providers[0]?.unlinked).toBe(0)
    expect(JSON.stringify(report)).not.toContain('private-sentinel')

    // Even identical daily totals can belong to a different owner after a fork.
    expect(
      await readTurnMeasurements({ ...query, sourceGeneration: 'reassigned' }, () => {})
    ).toMatchObject({ rows: [], truncated: true })

    // A previous scan with the same grand total but a different local day must be left unlinked.
    expect(
      await readTurnMeasurements(
        { ...query, through: '2026-10-13', daily: [['2026-10-13', 230]] },
        () => {}
      )
    ).toMatchObject({ rows: [], truncated: true })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('replays a copied Codex suffix without inheriting the original cumulative counter', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-copied-rollout-'))
  try {
    const path = join(dir, 'rollout-source.jsonl')
    const count = (field: string, tokens: number) => ({
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'token_count',
        info: { [field]: { input_tokens: tokens, total_tokens: tokens } }
      }
    })
    const jsonl = (...records: unknown[]) => records.map((r) => `${JSON.stringify(r)}\n`).join('')
    const prefix = jsonl(
      { type: 'session_meta', payload: { id: 'copy-λ' } },
      count('total_token_usage', 20)
    )
    const suffix = jsonl(
      { type: 'session_meta', payload: { id: 'source' } },
      { type: 'turn_context', payload: { turn_id: 'new', model: 'gpt-5' } },
      count('last_token_usage', 20),
      count('total_token_usage', 100)
    )
    await writeFile(path, prefix + suffix)
    const source = await parseCodexUsageFile(path, () => null, {
      legacySourceSkipBytes: Buffer.byteLength(prefix)
    })
    const sourceCache = cacheFor(dir)
    await writeUsageSourceCache(sourceCache, [source], 'copied')
    const result = await readTurnMeasurements(
      {
        sourceCache,
        sourceGeneration: 'copied',
        providerId: 'codex',
        sessionIds: ['source'],
        from: day,
        through: day,
        daily: [[day, 120]]
      },
      () => {}
    )
    expect(result).toMatchObject({ truncated: false, rows: [{ key: 'new', total: 120 }] })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
