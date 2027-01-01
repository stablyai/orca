import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botItemWorkerMs } from '#shared/bots/items/bot-item-activity'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { retireSettledRun } from '../../runtime/orchestration/db/maintenance/settled-run-retirement'
import { retireSettledRunWithHolds } from '../../runtime/orchestration/db/maintenance/settled-run-retirement-holds'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { botItemDispatchHolds } from './bot-item-dispatch-holds'
import { readEndedWorkerRuns } from './bot-item-ended-workers'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsHost, type BotItemsHostDeps } from './bot-items-runtime'
import { BotItemsStore } from './bot-items-store'

let db: OrchestrationDb
let store: BotItemsStore
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  store = BotItemsStore.open(':memory:')
})
afterEach(() => {
  vi.restoreAllMocks()
  store.dispose()
  db.close()
})

function workRuntime(): BotWorkRuntime {
  const dbs = { getOrchestrationDb: () => db, getOrchestrationFleetAgentStatusSnapshot: () => [] }
  const host = { getAgentStatusSnapshotFn: null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
  return { parts: { orchestration: dbs, host } } as unknown as BotWorkRuntime
}

const newJoin = (): BotItemLinkJoin =>
  new BotItemLinkJoin(workRuntime(), () => ({ pr: {}, issue: {} }))

function failedWorker(
  startedAt: string,
  settledAt: string,
  followUpOf?: string,
  runId = 'run_legacy_local'
): string {
  const { id } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: db.tasks.createTask({ runId, spec: 'Polish the strip' }).id,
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

const BOT = { kind: 'bot', botId: 'bot', chatId: 'chat' } as const

function itemLinking(ref: string): string {
  return store.add(
    {
      ownerBotId: 'bot',
      chatId: 'chat',
      source: { kind: 'home', title: null },
      title: 'Strip',
      status: 'working',
      links: [{ kind: 'dispatch', ref }]
    },
    BOT
  ).uid
}

/** Cleanup of one Run as orchestration's maintenance does it, asking a real items host first. */
function retirement() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup reads only the items store and the worker records.
  const deps = {
    db: { items: () => store },
    workRuntime: workRuntime()
  } as unknown as BotItemsHostDeps
  const host = new BotItemsHost(deps)
  host.store(false)
  const no = (): boolean => false
  const liveness = { isLiveHandle: no, isLivePane: no, waitedMailboxes: () => [] }
  return (runId: string) =>
    retireSettledRunWithHolds({
      db,
      runId,
      liveness,
      startSteps: (current) => retireSettledRun(db, runId, current),
      holds: botItemDispatchHolds(() => host),
      slice: async (step) => step(),
      isStopped: no
    })
}

function agedRun(id: string): string {
  db.db
    .prepare(
      `INSERT INTO runs(id, objective, created_at, updated_at)
       VALUES (?, 'aged', '2020-01-01 00:00:00', '2020-01-01 00:00:00')`
    )
    .run(id)
  return id
}

/** Every row of these Runs' work, settled and last touched in 2020. */
function ageWork(): void {
  db.db.exec("UPDATE tasks SET status = 'failed'")
  for (const table of ['tasks', 'worker_dispatches', 'worker_terminal_resources', 'messages']) {
    for (const column of db.db.prepare(`PRAGMA table_info(${table})`).all()) {
      const name = String(column.name)
      if (name.endsWith('_at')) {
        db.db.exec(`UPDATE ${table} SET ${name} = '2020-01-01 00:00:00' WHERE ${name} IS NOT NULL`)
      }
    }
  }
}

it('keeps how a worker ended, and its earlier run, after orchestration retires both', async () => {
  const first = failedWorker('2026-12-01 10:00:00', '2026-12-01 10:05:00')
  const followUp = failedWorker('2026-12-01 11:00:00', '2026-12-01 11:02:00', first)
  const uid = itemLinking(first)
  const { runs } = await readEndedWorkerRuns(newJoin(), db, [{ ref: first, dispatchId: first }])
  store.keepWorkerRuns(runs)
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

it('leaves a Run on record until how its linked worker ended is kept', async () => {
  const runId = agedRun('run_aged')
  const ref = failedWorker('2020-01-01 10:00:00', '2020-01-01 10:05:00', undefined, runId)
  ageWork()
  const uid = itemLinking(ref)
  store.close(uid, 'done', undefined, BOT)
  const retire = retirement()
  const kept = () => store.viewRows([uid]).workerRuns?.[ref]
  const onRecord = () => Boolean(db.dispatches.getDispatchContextById(ref))

  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const reader = vi
    .spyOn(orchestrationReader(), 'read')
    .mockRejectedValue(new Error('reader unavailable'))
  expect(await retire(runId)).toBe('skipped')
  expect([onRecord(), kept()]).toEqual([true, undefined])
  reader.mockRestore()

  const write = vi.spyOn(store, 'keepWorkerRuns').mockReturnValue(false)
  expect(await retire(runId)).toBe('skipped')
  expect([onRecord(), kept()]).toEqual([true, undefined])
  write.mockRestore()

  expect(await retire(runId)).toBe('retired')
  expect(onRecord()).toBe(false)
  expect(kept()).toMatchObject({
    state: 'failed',
    startedAt: Date.parse('2020-01-01T10:00:00Z'),
    settledAt: Date.parse('2020-01-01T10:05:00Z')
  })
})

it("keeps a follow-up's end when its Run is retired before the linked worker's", async () => {
  const [firstRun, nextRun] = [agedRun('run_first'), agedRun('run_next')]
  const first = failedWorker('2020-01-01 10:00:00', '2020-01-01 10:05:00', undefined, firstRun)
  const next = failedWorker('2020-01-01 11:00:00', '2020-01-01 11:02:00', first, nextRun)
  ageWork()
  const uid = itemLinking(first)
  store.close(uid, 'done', undefined, BOT)
  const retire = retirement()
  expect(await retire(nextRun)).toBe('retired')
  expect(await retire(firstRun)).toBe('retired')
  expect(store.viewRows([uid]).workerRuns?.[first]).toMatchObject({
    dispatchId: next,
    settledAt: Date.parse('2020-01-01T11:02:00Z'),
    earlierRunsMs: 5 * 60_000
  })
})
