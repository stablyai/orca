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
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { openRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../runtime/orchestration/db/remote-owned/remote-placements'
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

/** One attempt at the Task, started from the bot's chat (or another session's). */
function attempt(
  orchestration: OrchestrationDb,
  taskId: string,
  opts: { creator?: typeof CHAT; worker?: typeof CHAT } = {}
): string {
  return orchestration.createDispatchContext({
    taskId,
    assigneeHandle: opts.worker ? formatOrcaSessionAddress(opts.worker) : `term_${taskId}`,
    creator: { kind: 'session', orcaSessionId: opts.creator ?? CHAT },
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

function hostOf(
  orchestration: OrchestrationDb,
  chatDeleted?: (sessionId: string) => boolean
): BotChatTreeHost {
  const bot = makeTestBot()
  return {
    ...(chatDeleted ? { chatDeleted } : {}),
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

async function rows(orchestration: OrchestrationDb, chatDeleted?: (sessionId: string) => boolean) {
  const host = hostOf(orchestration, chatDeleted)
  const tree = await readBotChatTree(host, { botId: host.bots()[0]!.id })
  return {
    retired: tree.chats.flatMap((chat) => chat.retired ?? []),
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

it('orders attempts by when they were written, not by settle times that tie or run backwards', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'clock skew' }).id
  const first = attempt(orchestration, task)
  orchestration.failDispatch(first, 'boom')
  const second = attempt(orchestration, task)
  orchestration.failDispatch(second, 'boom again')
  // The same second, then a newer attempt that reads as settled earlier.
  settledAt(orchestration, first, '2026-01-01 00:00:05')
  settledAt(orchestration, second, '2026-01-01 00:00:05')
  const tied = await rows(orchestration)
  expect(tied.workers.map((worker) => worker.dispatchId)).toEqual([second])
  expect(tied.retired).toEqual([`worker:${first}`])

  settledAt(orchestration, second, '2026-01-01 00:00:01')
  const inverted = await rows(orchestration)
  expect(inverted.workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([
    [second, 'failed']
  ])
  expect(inverted.failedTotal).toBe(1)
})

it('keeps the failure when the retry that replaced it had its chat deleted', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'deleted retry' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  const retryChat = testOrcaSessionId('deleted-retry')
  attempt(orchestration, task, { worker: retryChat })

  const { workers, failedTotal, retired } = await rows(orchestration, (id) => id === retryChat)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[failed, 'failed']])
  expect(failedTotal).toBe(1)
  expect(retired).toEqual([])
})

it("drops the failure when another session's attempt retried the Task", async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'cross-bot retry' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  attempt(orchestration, task, { creator: testOrcaSessionId('other-bot-chat') })

  const { workers, failedTotal, retired } = await rows(orchestration)
  expect(workers).toEqual([])
  expect(failedTotal).toBe(0)
  expect(retired).toEqual([`worker:${failed}`])
})

/** A Run with a paired server, and the Task placed there as its attempt `dispatchId`. */
function placeOnServer(
  orchestration: OrchestrationDb,
  runId: string,
  task: string,
  dispatchId: string
) {
  const link = openRemoteRunLink(orchestration, runId, {
    environmentId: 'env_server',
    name: 'Server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  reserveRemotePlacement(orchestration, {
    link,
    taskId: task,
    requestKey: 'key',
    create: { spec: 'server work' },
    creator: { kind: 'session', orcaSessionId: CHAT }
  })
  recordRemoteStart(orchestration, {
    conversationId: link.conversation_id,
    taskId: task,
    dispatchId,
    requestKey: 'key',
    agent: 'claude',
    worktreeId: 'repo::/server/child'
  })
  return link
}

function serverRun(orchestration: OrchestrationDb): string {
  return orchestration.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
}

it('drops a local failure once a paired server runs the retry', async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'move it to the server' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  settledAt(orchestration, failed, '2026-01-01 00:00:00')
  placeOnServer(orchestration, runId, task, 'ctx_remote000001')

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([
    ['ctx_remote000001', 'running']
  ])
  expect(failedTotal).toBe(0)
})

/** The server's attempt failed; a late status update dates it in the future. */
function serverFailed(orchestration: OrchestrationDb, dispatchId: string) {
  orchestration.db
    .prepare(
      `UPDATE remote_dispatches SET status = 'failed', worker_state = 'failed', last_failure = 'boom',
         updated_at = '2099-01-01 00:00:00' WHERE dispatch_id = ?`
    )
    .run(dispatchId)
}

/** A local start after the server's attempt, as a retry of it (worker-start --retry-of) or fresh. */
function localStart(orchestration: OrchestrationDb, task: string, retryOf?: string): string {
  orchestration.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ?").run(task)
  const id = attempt(orchestration, task)
  if (retryOf) {
    orchestration.db
      .prepare('UPDATE dispatch_contexts SET retry_of_dispatch_id = ? WHERE id = ?')
      .run(retryOf, id)
  }
  return id
}

it("drops a server's failure once a local start retried it, whatever its updates say", async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'back home' }).id
  placeOnServer(orchestration, runId, task, 'ctx_remote000002')
  serverFailed(orchestration, 'ctx_remote000002')
  const retry = localStart(orchestration, task, 'ctx_remote000002')

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[retry, 'running']])
  expect(failedTotal).toBe(0)
})

it("keeps a server's failure when a fresh local start has no record of following it", async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'fresh start' }).id
  placeOnServer(orchestration, runId, task, 'ctx_remote000005')
  serverFailed(orchestration, 'ctx_remote000005')
  localStart(orchestration, task)

  const { failedTotal, retired } = await rows(orchestration)
  expect(failedTotal).toBe(1)
  expect(retired).toEqual([])
})

it("drops a server's failure once the server runs a retry the placement holds", async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'retry there' }).id
  const link = placeOnServer(orchestration, runId, task, 'ctx_remote000006')
  serverFailed(orchestration, 'ctx_remote000006')
  recordRemoteStart(orchestration, {
    conversationId: link.conversation_id,
    taskId: task,
    dispatchId: 'ctx_remote000007',
    requestKey: 'key',
    agent: 'claude'
  })

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([
    ['ctx_remote000007', 'running']
  ])
  expect(failedTotal).toBe(0)
})

it('keeps both failures when the placement that ordered them is gone', async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'refused restart' }).id
  const older = attempt(orchestration, task)
  orchestration.failDispatch(older, 'boom')
  placeOnServer(orchestration, runId, task, 'ctx_remote000003')
  serverFailed(orchestration, 'ctx_remote000003')
  // A fresh start there was refused, and its reservation went with the placement.
  orchestration.db.prepare('DELETE FROM remote_placements WHERE task_id = ?').run(task)

  const { workers, failedTotal } = await rows(orchestration)
  expect(workers.map((worker) => worker.dispatchId).sort()).toEqual(
    ['ctx_remote000003', older].sort()
  )
  expect(failedTotal).toBe(2)
})

it("keeps the newest shown failure across hosts when the latest retry's chat was deleted", async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'mixed history' }).id
  placeOnServer(orchestration, runId, task, 'ctx_remote000004')
  serverFailed(orchestration, 'ctx_remote000004')
  const local = localStart(orchestration, task, 'ctx_remote000004')
  orchestration.failDispatch(local, 'boom')
  orchestration.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ?").run(task)
  const retryChat = testOrcaSessionId('mixed-retry')
  attempt(orchestration, task, { worker: retryChat })

  const { workers, failedTotal, retired } = await rows(orchestration, (id) => id === retryChat)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[local, 'failed']])
  expect(failedTotal).toBe(1)
  expect(retired).toEqual(['worker:ctx_remote000004'])
})

it("keeps the failure when another bot's retry had its chat deleted", async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'deleted elsewhere' }).id
  const failed = attempt(orchestration, task)
  orchestration.failDispatch(failed, 'boom')
  const retryChat = testOrcaSessionId('other-bot-worker')
  attempt(orchestration, task, { creator: testOrcaSessionId('other-bot'), worker: retryChat })

  const { workers, failedTotal } = await rows(orchestration, (id) => id === retryChat)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[failed, 'failed']])
  expect(failedTotal).toBe(1)
})

it('keeps only the newest shown failure when the latest retry had its chat deleted', async () => {
  const orchestration = openDb()
  const task = orchestration.createTask({ runId: 'run_legacy_local', spec: 'three tries' }).id
  const first = attempt(orchestration, task)
  orchestration.failDispatch(first, 'boom')
  const second = attempt(orchestration, task)
  orchestration.failDispatch(second, 'boom again')
  const retryChat = testOrcaSessionId('third-try')
  attempt(orchestration, task, { worker: retryChat })

  const { workers, failedTotal, retired } = await rows(orchestration, (id) => id === retryChat)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[second, 'failed']])
  expect(failedTotal).toBe(1)
  expect(retired).toEqual([`worker:${first}`])
})

it("keeps a local retry's failure newest when the server's attempt reads as made later", async () => {
  const orchestration = openDb()
  const runId = serverRun(orchestration)
  const task = orchestration.createTask({ runId, spec: 'clock went back' }).id
  placeOnServer(orchestration, runId, task, 'ctx_remote000008')
  serverFailed(orchestration, 'ctx_remote000008')
  // The home's clock stepped back between recording the server's attempt and the local retry.
  orchestration.db
    .prepare(
      "UPDATE remote_dispatches SET created_at = '2099-01-01 00:00:00' WHERE dispatch_id = ?"
    )
    .run('ctx_remote000008')
  const retry = localStart(orchestration, task, 'ctx_remote000008')
  orchestration.failDispatch(retry, 'boom again')

  const { workers, failedTotal, retired } = await rows(orchestration)
  expect(workers.map((worker) => [worker.dispatchId, worker.state])).toEqual([[retry, 'failed']])
  expect(failedTotal).toBe(1)
  expect(retired).toEqual(['worker:ctx_remote000008'])
})
