import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_LEGACY_RUN_ID } from '#shared/orchestration/orchestration-rpc-contract'
import type {
  WorkerListResult,
  WorkerShowResult
} from '#shared/orchestration/workers/orchestration-worker-view-results'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

let fixture: WorkerReleaseFixture | undefined

afterEach(() => {
  fixture?.db.close()
  fixture = undefined
  vi.restoreAllMocks()
})

function setup() {
  fixture = createWorkerReleaseFixture()
  return fixture
}

async function listWorkers(fix: WorkerReleaseFixture): Promise<WorkerListResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList returns WorkerListResult.
  return (await fix.call('orchestration.workerList', { run: fix.activeRunId })) as WorkerListResult
}

async function showWorker(
  fix: WorkerReleaseFixture,
  dispatchId: string
): Promise<WorkerShowResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerShow returns WorkerShowResult.
  return (await fix.call('orchestration.workerShow', { dispatch: dispatchId })) as WorkerShowResult
}

it('exposes the newest replyable pendingQuestionId on workerList and workerShow and clears it as questions are answered', async () => {
  const fix = setup()
  const { dispatchId } = await fix.startWorker()

  const initialList = await listWorkers(fix)
  const initialShow = await showWorker(fix, dispatchId)
  expect(initialList.workers[0]?.projection?.attention?.categories).not.toContain('input')
  expect(initialList.workers[0]?.projection).not.toHaveProperty('pendingQuestionId')
  expect(initialShow.projection).not.toHaveProperty('pendingQuestionId')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ask returns the created question messageId.
  const firstAsk = (await fix.call('orchestration.ask', {
    from: 'term_worker',
    question: 'Use branch A or B?',
    wait: false
  })) as { messageId: string }
  const firstId = firstAsk.messageId

  // Verify #21455 send warning still fires while worker-list and worker-show also surface the question id.
  expect(
    await fix.call('orchestration.send', {
      from: 'term_coord',
      to: `dispatch:${dispatchId}`,
      subject: 'Note',
      body: 'Checking'
    })
  ).toMatchObject({
    warnings: [
      expect.objectContaining({ code: 'pending_ask', recipient: `dispatch:${dispatchId}` })
    ]
  })

  const afterFirstList = await listWorkers(fix)
  // Also exercise the terminalState-filtered SQL branch in listWorkerTerminalResources (separate bind array).
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList returns WorkerListResult.
  const filteredList = (await fix.call('orchestration.workerList', {
    run: fix.activeRunId,
    terminalState: 'active',
    paginate: true
  })) as WorkerListResult
  const afterFirstShow = await showWorker(fix, dispatchId)
  expect(afterFirstList.workers[0]?.projection).toMatchObject({
    attention: { categories: expect.arrayContaining(['input']) },
    pendingQuestionId: firstId
  })
  expect(filteredList.workers[0]?.projection?.pendingQuestionId).toBe(firstId)
  expect(afterFirstShow.projection).toMatchObject({
    attention: { categories: expect.arrayContaining(['input']) },
    pendingQuestionId: firstId
  })

  // A second open question supersedes pendingQuestionId; answering it falls back to the older open one.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ask returns the created question messageId.
  const secondAsk = (await fix.call('orchestration.ask', {
    from: 'term_worker',
    question: 'Also update fixtures?',
    wait: false
  })) as { messageId: string }
  const secondId = secondAsk.messageId

  expect((await listWorkers(fix)).workers[0]?.projection?.pendingQuestionId).toBe(secondId)
  expect((await showWorker(fix, dispatchId)).projection?.pendingQuestionId).toBe(secondId)

  await fix.call('orchestration.reply', {
    from: 'term_coord',
    id: secondId,
    body: 'Yes, update them.'
  })
  expect((await listWorkers(fix)).workers[0]?.projection?.pendingQuestionId).toBe(firstId)
  expect((await showWorker(fix, dispatchId)).projection?.pendingQuestionId).toBe(firstId)

  await fix.call('orchestration.reply', {
    from: 'term_coord',
    id: firstId,
    body: 'Use branch A.'
  })
  const settledList = await listWorkers(fix)
  const settledShow = await showWorker(fix, dispatchId)
  expect(settledList.workers[0]?.projection?.attention?.categories).not.toContain('input')
  expect(settledList.workers[0]?.projection).not.toHaveProperty('pendingQuestionId')
  expect(settledShow.projection).not.toHaveProperty('pendingQuestionId')
})

it('omits unreplyable legacy questions from pendingQuestionId while keeping input attention', async () => {
  const fix = setup()
  const { dispatchId } = await fix.startWorker()

  // Seed legacy pending questions matching the three conditions replyAccess refuses with legacy_read_only.
  fix.db.db
    .prepare(
      `INSERT OR IGNORE INTO runs (id, objective, home_database, consumer_generation, legacy)
       VALUES (?, 'Legacy', 'this_database', 0, 1)`
    )
    .run(ORCHESTRATION_LEGACY_RUN_ID)

  const legacyCases = [
    { id: 'msg_legacy_direct', runId: fix.activeRunId, contract: 'legacy_direct' },
    { id: 'msg_audit_only', runId: fix.activeRunId, contract: 'audit_only' },
    { id: 'msg_legacy_run', runId: ORCHESTRATION_LEGACY_RUN_ID, contract: 'current_delivery' }
  ] as const

  for (const entry of legacyCases) {
    fix.db.db
      .prepare(
        `INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, body, type)
         VALUES (?, ?, ?, ?, ?, 'Question', 'Legacy?', 'question')`
      )
      .run(entry.id, entry.runId, entry.contract, `dispatch:${dispatchId}`, `run:${entry.runId}`)
    fix.db.db
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
         VALUES (?, ?, ?, 'term_worker', 'pending')`
      )
      .run(entry.id, fix.activeRunId, dispatchId)

    await expect(
      fix.call('orchestration.reply', { from: 'term_coord', id: entry.id, body: 'Answer' })
    ).rejects.toMatchObject({ code: 'legacy_read_only' })
  }

  const legacyOnlyList = await listWorkers(fix)
  const legacyOnlyShow = await showWorker(fix, dispatchId)
  expect(legacyOnlyList.workers[0]?.projection?.attention?.categories).toContain('input')
  expect(legacyOnlyList.workers[0]?.projection).not.toHaveProperty('pendingQuestionId')
  expect(legacyOnlyShow.projection?.attention?.categories).toContain('input')
  expect(legacyOnlyShow.projection).not.toHaveProperty('pendingQuestionId')

  // Once a replyable question is also open, pendingQuestionId names the replyable one.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ask returns the created question messageId.
  const liveAsk = (await fix.call('orchestration.ask', {
    from: 'term_worker',
    question: 'Current question?',
    wait: false
  })) as { messageId: string }

  expect((await listWorkers(fix)).workers[0]?.projection?.pendingQuestionId).toBe(liveAsk.messageId)
  expect((await showWorker(fix, dispatchId)).projection?.pendingQuestionId).toBe(liveAsk.messageId)
})
