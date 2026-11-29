// Perf contract for the untaken-request sweep: a pass reads its open requests once, in the partial
// unread-mail index's own order with no sort, however many there are. A read per 50-row page
// re-scanned and sorted the whole unread session-mail range for each page.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import type { ChatMailAdmitFacts } from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import {
  OPEN_REQUESTS_SQL,
  startBotRequestUntakenSweep,
  UNTAKEN_START_LOOK_MS,
  type UntakenSweepReads
} from './bot-request-untaken-sweep'

const OTHER_CHAT = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000c2')}`

let directory = ''
let db: OrchestrationDb
let runId = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-untaken-perf-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  runId = db.createRun({
    objective: 'asker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
  }).id
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const runtime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these runtime members here
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: () => {},
    readMachineName: () => 'Server',
    orchestrationSenderNames: { sender: () => ({ name: 'Helper', party: {} }) }
  }) as never

/** A question to `to`, admitted as the orchestration database admits it, sent `minutesAgo`. */
function request(
  subject: string,
  { minutesAgo = 16, to = OTHER_CHAT }: { minutesAgo?: number; to?: string } = {}
): string {
  const record: BotRequestRecord = {
    fromBotId: 'asker',
    fromBotName: 'Asker',
    toBotId: 'helper',
    toBotName: 'Helper',
    purpose: 'question',
    depth: 1,
    askers: [],
    request: null,
    conversation: null
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose: 'question',
    depth: 1,
    record: JSON.stringify(record),
    message: { from: `run:${runId}`, to, subject, type: 'question', runId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  const id = admitted.message.id
  db.db
    .prepare(`UPDATE bot_requests SET created_at = datetime('now', ?) WHERE message_id = ?`)
    .run(`-${minutesAgo} minutes`, id)
  return id
}

const IDLE: ChatMailAdmitFacts = {
  attached: true,
  fenced: true,
  refusal: null,
  behindPrompt: false
}

const reads = (
  admit: ChatMailAdmitFacts,
  { working }: { working: boolean }
): UntakenSweepReads => ({ paused: () => false, facts: async () => ({ admit, working }) })

/** Fake timers for the sweep's own scheduling; SQLite's clock stays real. */
async function withFakeTimers(run: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await run()
  } finally {
    vi.useRealTimers()
  }
}

it('reads the open requests once per pass, whatever their number, with no sort', async () => {
  await withFakeTimers(async () => {
    for (let index = 0; index < 120; index += 1) {
      request(`waiting ${index}`, { to: OTHER_CHAT })
    }
    request('not yet due', { minutesAgo: 1 })
    const prepare = db.db.prepare.bind(db.db)
    const reads_: string[] = []
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('JOIN bot_requests r')) {
        reads_.push(sql)
      }
      return prepare(sql)
    })
    try {
      const stop = startBotRequestUntakenSweep(
        runtime(),
        db,
        () => true,
        reads(IDLE, { working: true })
      )
      await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
      expect(reads_).toHaveLength(1)
      stop()
    } finally {
      spy.mockRestore()
    }
    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${OPEN_REQUESTS_SQL}`)
      .all()
      .map((row) => String(row.detail))
    expect(plan.join('\n')).not.toContain('TEMP B-TREE')
    expect(plan.join('\n')).toContain('idx_messages_unread_current_inbox')
  })
})
