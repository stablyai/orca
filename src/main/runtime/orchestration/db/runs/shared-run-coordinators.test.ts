import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { runIdsWithPointerWorkBoundToPane } from './run-pane-pointer-work'
import { headlessCoordinatorKey } from '../../addressing/headless-coordinator-key'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { handOverCoordinatorChatRuns } from './run-coordinator-handover'
import { deleteRetiredRun } from '../maintenance/settled-run-retirement'

const first = { terminalHandle: 'term_first', paneKey: 'pane-first', orcaSessionId: null }
const second = { terminalHandle: 'term_second', paneKey: 'pane-second', orcaSessionId: null }
const connections: OrchestrationDb[] = []
const directories: string[] = []

function open(path = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(path)
  connections.push(db)
  return db
}

function bind(db: OrchestrationDb, runId: string, caller: typeof first) {
  return db.runBindings.bindRun({
    runId,
    coordinatorHandle: caller.terminalHandle,
    coordinatorPaneKey: caller.paneKey
  })
}

afterEach(() => {
  for (const db of connections.splice(0)) {
    db.close()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps both coordinators across connections and consumes their common mailbox only once', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-shared-run-'))
  directories.push(directory)
  const path = join(directory, 'orchestration.db')
  const db = open(path)
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  const message = db.messages.insertMessage({
    runId: run.id,
    from: 'worker',
    to: first.terminalHandle,
    subject: 'report'
  })
  const delivery = db.runDeliveries.getOrCreateRunDelivery({
    runId: run.id,
    consumerGeneration: 1
  })!
  expect(delivery.messages.map((row) => row.subject)).toEqual(['report'])
  expect(bind(db, run.id, second)?.consumer_generation).toBe(1)

  const other = open(path)
  expect(other.runs.getCoordinatedRun(first, run.id)?.shared).toBe(1)
  expect(other.runs.getCoordinatedRun(second, run.id)?.shared).toBe(1)
  expect(other.runs.firstRunBoundToPane(second.paneKey)?.id).toBe(run.id)
  expect(runIdsWithPointerWorkBoundToPane(other, second.paneKey)).toEqual([run.id])
  expect(other.runs.getCoordinatedRun({ ...second, paneKey: 'outsider' }, run.id)).toBeUndefined()
  const taken = other.runDeliveries.takeRunDelivery({
    runId: run.id,
    consumerGeneration: 1,
    taker: { kind: 'terminal', handle: second.terminalHandle }
  })!
  expect(taken.delivery.id).toBe(delivery.delivery.id)
  expect(taken.messages.map((row) => row.id)).toEqual([message.id])
  expect(
    db.runDeliveries.takeRunDelivery({
      runId: run.id,
      consumerGeneration: 1,
      taker: { kind: 'terminal', handle: first.terminalHandle }
    })
  ).toBeUndefined()
  expect(db.runDeliveries.getRunMailboxHistory(run.id).map((row) => row.subject)).toEqual([
    'report'
  ])

  const another = db.runs.createRun({
    objective: 'other work',
    coordinatorHandle: 'term_other',
    coordinatorPaneKey: 'pane-other'
  })
  bind(db, another.id, first)
  expect(other.runs.getCoordinatedRun(first, run.id)).toBeUndefined()
  expect(runIdsWithPointerWorkBoundToPane(other, first.paneKey)).toEqual([])
  expect(other.runs.getCoordinatedRun(second, run.id)?.consumer_generation).toBe(1)
  expect(other.runs.getCurrentRunForPane(first.paneKey)?.id).toBe(another.id)
  bind(db, run.id, first)
  expect(other.runs.getCoordinatedRun(first, run.id)?.consumer_generation).toBe(1)
  expect(other.runs.getCoordinatedRun(second, run.id)?.consumer_generation).toBe(1)
})

it('retains ordinary Run fencing and refuses a worker joining its own shared Run', () => {
  const db = open()
  const ordinary = db.runs.createRun({
    objective: 'ordinary work',
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  expect(bind(db, ordinary.id, second)?.consumer_generation).toBe(2)
  expect(db.runs.getCoordinatedRun(first, ordinary.id)).toBeUndefined()
  expect(() => db.runDeliveries.requireCurrentConsumer(ordinary.id, 1)).toThrow(
    expect.objectContaining({ code: 'consumer_fenced' })
  )
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  createRootDispatch(db, task.id, second.terminalHandle, second.paneKey)
  expect(() => bind(db, run.id, second)).toThrow(
    expect.objectContaining({ code: 'worker_cannot_coordinate_own_run' })
  )
  expect(db.runs.getCoordinatedRun(second, run.id)).toBeUndefined()
  expect(db.runs.getCoordinatedRun(first, run.id)?.consumer_generation).toBe(1)
})

it('refuses a departed creator rejoining while working a Dispatch in its original shared Run', () => {
  const db = open()
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  bind(db, run.id, second)
  const other = db.runs.createRun({
    objective: 'other work',
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  bind(db, other.id, first)
  expect(db.runs.getCoordinatedRun(first, run.id)).toBeUndefined()
  expect(bind(db, run.id, first)?.consumer_generation).toBe(1)
  bind(db, other.id, first)

  const task = db.tasks.createTask({ runId: run.id, spec: 'delegated work' })
  createRootDispatch(db, task.id, first.terminalHandle, first.paneKey)
  expect(() => bind(db, run.id, first)).toThrow(
    expect.objectContaining({ code: 'worker_cannot_coordinate_own_run' })
  )
  expect(db.runs.getCoordinatedRun(first, run.id)).toBeUndefined()
  expect(db.runs.getCoordinatedRun(first, other.id)?.id).toBe(other.id)
  expect(db.runs.getCoordinatedRun(second, run.id)?.consumer_generation).toBe(1)
})

it('hands over a closed chat membership without fencing the other shared coordinators', () => {
  const db = open()
  const closed = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
  const home = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: closed
  })
  bind(db, run.id, second)
  expect(handOverCoordinatorChatRuns(db, closed, home)).toBe(true)
  expect(
    db.runs.getCoordinatedRun(
      { terminalHandle: null, paneKey: null, orcaSessionId: closed },
      run.id
    )
  ).toBeUndefined()
  expect(
    db.runs.getCoordinatedRun({ terminalHandle: null, paneKey: null, orcaSessionId: home }, run.id)
      ?.consumer_generation
  ).toBe(1)
  expect(db.runs.getCoordinatedRun(second, run.id)?.consumer_generation).toBe(1)
})

it('upgrades an ordinary Run without changing its owner or pending delivery', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-shared-run-migration-'))
  directories.push(directory)
  const path = join(directory, 'orchestration.db')
  const db = open(path)
  const run = db.runs.createRun({
    objective: 'existing work',
    coordinatorHandle: first.terminalHandle,
    coordinatorPaneKey: first.paneKey
  })
  db.messages.insertMessage({
    runId: run.id,
    from: 'worker',
    to: `run:${run.id}`,
    subject: 'unread'
  })
  const batch = db.runDeliveries.getOrCreateRunDelivery({ runId: run.id, consumerGeneration: 1 })!
  db.db.exec(`
    DROP TRIGGER trg_runs_forget_shared_coordinators;
    DROP TABLE shared_run_coordinators;
    ALTER TABLE runs DROP COLUMN shared;
    PRAGMA user_version = 53;
  `)
  connections.pop()!.close()
  const migrated = open(path)
  expect(migrated.runs.getCoordinatedRun(first, run.id)).toMatchObject({
    shared: 0,
    consumer_generation: 1
  })
  expect(migrated.mailboxDeliveries.getDeliveryRaw(batch.delivery.id)?.status).toBe('outstanding')
  expect(migrated.runDeliveries.getUnreadRunMailbox(run.id).map((row) => row.subject)).toEqual([
    'unread'
  ])
})

it('keeps a headless coordinator’s Run through settled retention when it rejoins', () => {
  const db = open()
  const bot = {
    terminalHandle: 'bot:dispatcher',
    paneKey: headlessCoordinatorKey('bot:dispatcher')!,
    orcaSessionId: null
  }
  const run = db.runs.createRun({
    objective: 'scheduled work',
    shared: true,
    coordinatorHandle: bot.terminalHandle,
    coordinatorPaneKey: bot.paneKey
  })
  db.db
    .prepare("UPDATE runs SET created_at = '2000-01-01', updated_at = '2000-01-01' WHERE id = ?")
    .run(run.id)
  expect(bind(db, run.id, bot)?.consumer_generation).toBe(1)
  expect(
    deleteRetiredRun(db, run.id, {
      isLiveHandle: () => false,
      isLivePane: () => false,
      waitedMailboxes: () => []
    })
  ).toBe(false)
  expect(db.runs.getCoordinatedRun(bot, run.id)?.shared).toBe(1)
})

it('never matches a bot named like a terminal leaf to the Run that terminal coordinates', () => {
  const db = open()
  const leaf = '00000000-0000-4000-8000-000000000001'
  const run = db.runs.createRun({
    objective: 'terminal work',
    coordinatorHandle: 'term_real',
    coordinatorPaneKey: `tab:${leaf}`
  })
  const bot = { ...first, paneKey: headlessCoordinatorKey(`bot:${leaf}`)! }
  expect(db.runs.getCoordinatedRun(bot, run.id)).toBeUndefined()
  expect(db.runs.getCurrentRunForCoordinator(bot)).toBeUndefined()
})
