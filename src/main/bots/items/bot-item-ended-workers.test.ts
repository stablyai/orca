import { afterEach, beforeEach, expect, it } from 'vitest'
import { botItemWorkerMs } from '#shared/bots/items/bot-item-activity'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { readEndedWorkerRuns } from './bot-item-ended-workers'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsStore } from './bot-items-store'

let db: OrchestrationDb
let store: BotItemsStore
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  store = BotItemsStore.open(':memory:')
})
afterEach(() => {
  store.dispose()
  db.close()
})

function newJoin(): BotItemLinkJoin {
  const dbs = { getOrchestrationDb: () => db, getOrchestrationFleetAgentStatusSnapshot: () => [] }
  const host = { getAgentStatusSnapshotFn: null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
  const runtime = { parts: { orchestration: dbs, host } } as unknown as BotWorkRuntime
  return new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
}

function failedWorker(startedAt: string, settledAt: string, followUpOf?: string): string {
  const { id } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Polish the strip' }).id,
    startOptions: { agent: 'codex' },
    ...(followUpOf ? { followUpOf } : {})
  }).dispatch
  db.dispatchCompletion.failDispatch(id, 'exit', { workerProcessExited: true })
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET created_at = ?1, dispatched_at = ?1, completed_at = ?2 WHERE id = ?3'
    )
    .run(startedAt, settledAt, id)
  return id
}

it('keeps how a worker ended, and its earlier run, after orchestration retires both', async () => {
  const first = failedWorker('2026-12-01 10:00:00', '2026-12-01 10:05:00')
  const followUp = failedWorker('2026-12-01 11:00:00', '2026-12-01 11:02:00', first)
  const { uid } = store.add(
    {
      ownerBotId: 'bot',
      chatId: 'chat',
      source: { kind: 'home', title: null },
      title: 'Strip',
      status: 'working',
      links: [{ kind: 'dispatch', ref: first }]
    },
    { kind: 'bot', botId: 'bot', chatId: 'chat' }
  )
  store.keepWorkerRuns(
    await readEndedWorkerRuns(newJoin(), db, [{ ref: first, dispatchId: first }])
  )
  db.db.exec('PRAGMA foreign_keys = OFF; DELETE FROM dispatch_contexts')

  const link = { itemUid: uid, kind: 'dispatch', ref: first, addedEvent: 1 } as const
  const join = newJoin()
  const read = (await join.readLinkedWorkers([first])).get(first)
  const now = Date.parse('2026-12-31T00:00:00Z')
  const lost = join.linkView(link, read)
  expect(lost).toMatchObject({ state: 'missing' })
  expect(lost.kind === 'dispatch' && botItemWorkerMs(lost, now)).toBeNull()

  const kept = join.linkView(link, read, undefined, store.viewRows([uid]).workerRuns?.[first])
  expect(kept).toMatchObject({
    latest: followUp,
    state: 'failed',
    startedAt: Date.parse('2026-12-01T11:00:00Z'),
    settledAt: Date.parse('2026-12-01T11:02:00Z')
  })
  expect(kept.kind === 'dispatch' && botItemWorkerMs(kept, now)).toBe(7 * 60_000)
})
