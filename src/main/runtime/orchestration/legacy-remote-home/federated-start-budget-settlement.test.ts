import { botBudgetRemoteSourceId } from '#shared/bots/bot-budget-remote-source'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { recordBotBudgetUnstartedWork } from '../../bot-budget-unstarted-work'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionDatabase
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { withTestAgentSessionDatabase } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { failFederatedStart, reconcileUnstartedFederatedBudget } from './federated-start-failure'
import { federatedFailedReceipt } from './federated-worker-start-receipts'
import { createPendingWorkerLaunchReceipt } from '../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { openRemoteRunLink } from '../db/remote-owned/remote-run-links'
import {
  reserveRemotePlacement,
  releaseRemotePlacement
} from '../db/remote-owned/remote-placements'
import { getRemotePlacement } from '../db/remote-owned/remote-placement-hold'
import { settleBotBudgetRemoteAttempt } from '../../bot-budget-active-work'
import { readBotBudgetWork } from '../db/remote-owned/bot-budget-work-reads'

const NOW = Date.parse('2026-12-09T12:00:00.000Z')

async function settleProven(runtime: OrcaRuntimeService, db: OrchestrationDb, sourceId: string) {
  for (const attempt of readBotBudgetWork(db, { sourceIds: [sourceId] }).remoteAttempts) {
    await settleBotBudgetRemoteAttempt(runtime, 'bot', attempt)
  }
}

it('completes a known failed receipt despite a real cleanup write fault and retries its durable proof after reopening', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'federated-budget-failure-'))
  let db = new OrchestrationDb(join(directory, 'orchestration.db'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  try {
    let store = await openTestAgentSessionRecordStore(directory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup and reconciliation use only the real record store.
    const runtime = {
      openAgentSessionRecordStore: async () => store
    } as unknown as OrcaRuntimeService
    const run = db.runs.createRun({
      objective: 'worker failure',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    })
    const started = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'work',
      taskRunId: run.id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: 5
    })
    const sourceId = `dispatch:${started.dispatch.id}`
    const cleanup = await recordBotBudgetUnstartedWork(runtime, ['bot'], sourceId, { now: NOW })
    await withTestAgentSessionDatabase(directory, (sql) =>
      sql.exec(
        `CREATE TRIGGER fail_cleanup BEFORE UPDATE ON bot_budget_unavailable BEGIN SELECT RAISE(ABORT,'cleanup write fault'); END`
      )
    )
    const worker = await failFederatedStart(
      db,
      started.dispatch.id,
      new OrchestrationError('terminal_busy', 'Busy', { effectsApplied: false }),
      true,
      cleanup
    )
    expect(
      federatedFailedReceipt(
        worker,
        { runId: run.id, taskId: started.task.id },
        { environmentId: 'env', name: 'server' },
        { launch: createPendingWorkerLaunchReceipt({ agent: null }) }
      )
    ).toMatchObject({ state: 'failed', failedStage: 'remote_attach_refused', lastError: 'Busy' })
    expect(db.dispatches.getDispatchContextById(started.dispatch.id)?.status).toBe('failed')
    expect(await store.botBudgets.activeSources('bot')).toEqual([sourceId])
    await withTestAgentSessionDatabase(directory, (sql) => sql.exec('DROP TRIGGER fail_cleanup'))
    await closeTestAgentSessionDatabase(directory)
    db.close()
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    store = await openTestAgentSessionRecordStore(directory)
    expect(await reconcileUnstartedFederatedBudget(runtime, db, 'bot', started.dispatch.id)).toBe(
      true
    )
    expect(await store.botBudgets.activeSources('bot')).toEqual([])
    expect(
      await withTestAgentSessionDatabase(directory, (sql) =>
        sql
          .prepare('SELECT started_at,completed_at FROM bot_budget_unavailable WHERE source_id=?')
          .get(sourceId)
      )
    ).toEqual({ started_at: NOW, completed_at: NOW })
    const uncertain = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'unknown work',
      taskRunId: run.id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: 5
    })
    await recordBotBudgetUnstartedWork(runtime, ['bot'], `dispatch:${uncertain.dispatch.id}`, {
      now: NOW
    })
    db.workerDispatches.markWorkerStartUnknown(uncertain.dispatch.id, 'remote_attach', 'No answer')
    expect(await reconcileUnstartedFederatedBudget(runtime, db, 'bot', uncertain.dispatch.id)).toBe(
      false
    )
    expect(await store.botBudgets.activeSources('bot')).toEqual([
      `dispatch:${uncertain.dispatch.id}`
    ])
  } finally {
    vi.useRealTimers()
    db.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})

it('zeros only the refused incarnation while another transmitted send remains unknown, then clears both proven refusals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-budget-proof-'))
  const db = new OrchestrationDb(':memory:')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  try {
    const store = await openTestAgentSessionRecordStore(directory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the source recorder and its reconciliation use only the real record store.
    const runtime = {
      openAgentSessionRecordStore: async () => store
    } as unknown as OrcaRuntimeService
    const run = db.runs.createRun({
      objective: 'two sends',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    })
    const link = openRemoteRunLink(db, run.id, {
      environmentId: 'env',
      name: 'server',
      peerFingerprint: 'peer'
    })
    const reserve = () =>
      reserveRemotePlacement(db, {
        link,
        taskId: 'task',
        requestKey: 'request',
        creator: { kind: 'system' },
        create: { spec: 'work' }
      })
    const release = (sendAttempt: number) =>
      releaseRemotePlacement(
        db,
        {
          taskId: 'task',
          requestKey: 'request',
          conversationId: link.conversation_id,
          sendAttempt
        },
        { createdByStart: true }
      )
    const sourceId = botBudgetRemoteSourceId({
      conversationId: link.conversation_id,
      taskId: 'task',
      requestKey: 'request'
    })
    const first = reserve()
    const cleanupFirst = await recordBotBudgetUnstartedWork(runtime, ['bot'], sourceId, {
      now: NOW,
      incarnation: String(first.sendAttempt)
    })
    first.claimSend()
    const second = reserve()
    expect(second.nothingSent).toBe(false)
    const cleanupSecond = await recordBotBudgetUnstartedWork(runtime, ['bot'], sourceId, {
      now: NOW + 1,
      incarnation: String(second.sendAttempt)
    })
    release(second.sendAttempt)
    await cleanupSecond()
    expect(
      await withTestAgentSessionDatabase(directory, (sql) =>
        sql
          .prepare(
            `SELECT incarnation,completed_at FROM bot_budget_unavailable_history WHERE source_id=?`
          )
          .all(sourceId)
      )
    ).toEqual([{ incarnation: '1', completed_at: null }])
    expect(await store.botBudgets.activeSources('bot')).toEqual([sourceId])
    expect(getRemotePlacement(db, 'task')).toBeDefined()
    release(first.sendAttempt)
    await settleProven(runtime, db, sourceId)
    await cleanupFirst()
    expect(await store.botBudgets.activeSources('bot')).toEqual([])
    expect(getRemotePlacement(db, 'task')).toBeUndefined()
    expect(db.tasks.getTask('task')?.status).toBe('failed')
    expect(
      await withTestAgentSessionDatabase(directory, (sql) =>
        sql
          .prepare(
            `SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable_history WHERE source_id=?`
          )
          .all(sourceId)
      )
    ).toEqual([{ incarnation: '1', started_at: NOW, completed_at: NOW }])
  } finally {
    vi.useRealTimers()
    db.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
