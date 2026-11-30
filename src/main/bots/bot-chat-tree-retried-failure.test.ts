import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/attempt-outcome-projection'
import { makeTestBot } from './bot.test-fixture'
import { readBotChatTree, type BotChatTreeHost } from './bot-chat-tree-host'

const CHAT = testOrcaSessionId('retry-chat')

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
  dir = undefined
  db = undefined
})

const chatLink: ExternalConversationLink = {
  source: 'slack',
  externalId: 'x',
  sessionId: CHAT,
  agent: 'codex',
  paneKey: chatPaneKey(CHAT),
  createdAt: 0
}

function openDb(): OrchestrationDb {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-retry-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  return db
}

/** One attempt at the Task, started from the bot's chat. */
function attempt(orchestration: OrchestrationDb, taskId: string): string {
  return orchestration.createDispatchContext({
    taskId,
    assigneeHandle: `term_${taskId}`,
    creator: { kind: 'session', orcaSessionId: CHAT },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
}

/** Settled times are second-granular; set them apart so the order is the one under test. */
function settledAt(orchestration: OrchestrationDb, dispatchId: string, iso: string): void {
  orchestration.db
    .prepare('UPDATE dispatch_contexts SET created_at = ?, completed_at = ? WHERE id = ?')
    .run(iso, iso, dispatchId)
}

function startedAt(orchestration: OrchestrationDb, dispatchId: string, iso: string): void {
  orchestration.db
    .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
    .run(iso, dispatchId)
}

function hostOf(orchestration: OrchestrationDb): BotChatTreeHost {
  const bot = makeTestBot()
  return {
    bots: () => [bot],
    externalConversations: () => [chatLink],
    chatTabs: async () => [],
    statusRows: () => [],
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    sessionRecords: async () => null,
    db: () => orchestration,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }
}

async function rows(orchestration: OrchestrationDb) {
  const host = hostOf(orchestration)
  const tree = await readBotChatTree(host, { botId: host.bots()[0]!.id })
  return {
    workers: tree.chats.flatMap((chat) => [...chat.running, ...chat.finished]),
    failedTotal: tree.chats.reduce((total, chat) => total + chat.failedTotal, 0),
    finishedTotal: tree.chats.reduce((total, chat) => total + chat.finishedTotal, 0)
  }
}

it('drops a failed attempt once its Task is retried, so the retry alone shows', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'flaky work' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  settledAt(orchestration, failed, '2026-01-01T00:00:00.000Z')
  const retry = attempt(orchestration, task)
  startedAt(orchestration, retry, '2026-01-01T00:01:00.000Z')

  const running = await rows(orchestration)
  expect(running.workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([
    [retry, 'running']
  ])
  expect(running.failedTotal).toBe(0)

  orchestration.completeDispatch(retry)
  settledAt(orchestration, retry, '2026-01-01T00:02:00.000Z')
  const done = await rows(orchestration)
  expect(done.workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[retry, 'done']])
  expect(done.failedTotal).toBe(0)
  expect(done.finishedTotal).toBe(1)
})

it('drops the failure for a retry started within the same second it failed', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'quick retry' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  settledAt(orchestration, failed, '2026-01-01T00:00:00.900Z')
  const retry = attempt(orchestration, task)
  // Creation times are whole seconds, so a quick retry can read as created before the failure settled.
  startedAt(orchestration, retry, '2026-01-01 00:00:00')

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[retry, 'running']])
  expect(failedTotal).toBe(0)
})

it('keeps the latest failure when the retry fails too', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'still flaky' }).id
  const first = attempt(orchestration, task)
  orchestration.failDispatch(first, 'boom')
  settledAt(orchestration, first, '2026-01-01T00:00:00.000Z')
  const second = attempt(orchestration, task)
  orchestration.failDispatch(second, 'boom again')
  settledAt(orchestration, second, '2026-01-01T00:01:00.000Z')

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[second, 'failed']])
  expect(failedTotal).toBe(1)
})

it("leaves other Tasks' failures alone", async () => {
  const orchestration = openDb()
  const failed = attempt(
    orchestration,
    orchestration.createTask({ runId: 'run_legacy_local', spec: 'broken' }).id
  )
  orchestration.failDispatch(failed, 'boom')
  settledAt(orchestration, failed, '2026-01-01T00:00:00.000Z')
  const other = attempt(
    orchestration,
    orchestration.createTask({ runId: 'run_legacy_local', spec: 'other' }).id
  )
  startedAt(orchestration, other, '2026-01-01T00:01:00.000Z')

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => worker.dispatchId).sort()).toEqual([failed, other].sort())
  expect(failedTotal).toBe(1)
})
