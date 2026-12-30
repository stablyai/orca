import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  noteWorkerDispatchWritten,
  structuredWorkerChatLookup,
  structuredWorkerOwesWork
} from './structured-worker-custody'
import { structuredWorkerProcessIncarnation } from './structured-worker-incarnation'

// Not a UUID, so custody reads it as given rather than through a chat host's lineage.
const SESSION = 'structured-worker-chat'
const LOCATION: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: 'workspace_1',
  workspaceKind: 'folder'
}
const RECORD = { sessionId: SESSION, location: LOCATION }

type Rest = {
  presence: 'working' | 'resting' | 'prompt' | 'gone'
  /** Decided: reported, or no news. Undecided: held back, still owed. */
  decided: boolean
  workerState?: 'stopping'
}

describe('structuredWorkerOwesWork', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  /** A worker chat that owns its terminal and holds these open Dispatches. */
  function worker(dispatches: readonly (Rest | null)[]): OrchestrationDb {
    db?.close()
    db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'objective',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const incarnation = structuredWorkerProcessIncarnation(SESSION)
    dispatches.forEach((rest, index) => {
      const dispatchId = `dispatch_${index}`
      db!.db
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, process_incarnation, status)
           VALUES (?, ?, ?, ?, 'dispatched')`
        )
        .run(dispatchId, run.id, task.id, incarnation)
      db!.db
        .prepare('INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, ?)')
        .run(dispatchId, rest?.workerState ?? 'ready')
      if (rest) {
        db!.db
          .prepare(
            `INSERT INTO worker_presence
               (dispatch_id, presence, generation, report, reported_generation)
             VALUES (?, ?, 2, ?, ?)`
          )
          .run(
            dispatchId,
            rest.presence,
            rest.decided ? null : '{"from":"worker","reason":"finished"}',
            rest.decided ? 2 : 1
          )
      }
    })
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, process_incarnation, host_scope)
         VALUES ('resource_1', 'dispatch_0', 'dispatch_0', 'term_worker', ?, ?)`
      )
      .run(incarnation, JSON.stringify({ kind: 'local', hostId: 'local' }))
    return db
  }

  it('past decided rests, lets a worker whose rests are all decided go, and holds every other open task', () => {
    const owes = (...dispatches: (Rest | null)[]) =>
      structuredWorkerOwesWork(worker(dispatches), RECORD, true)

    expect(owes({ presence: 'resting', decided: true })).toBe(false)
    expect(owes({ presence: 'gone', decided: true })).toBe(false)
    // A follow-up the coordinator left open after the worker's reported rest owes nothing either.
    expect(
      owes({ presence: 'resting', decided: true }, { presence: 'resting', decided: true })
    ).toBe(false)

    // Never observed, at work, awaiting a person, a rest still held back, or a stop in doubt.
    expect(owes(null)).toBe(true)
    expect(owes({ presence: 'working', decided: true })).toBe(true)
    expect(owes({ presence: 'prompt', decided: true })).toBe(true)
    expect(owes({ presence: 'resting', decided: false })).toBe(true)
    expect(owes({ presence: 'gone', decided: false })).toBe(true)
    expect(owes({ presence: 'resting', decided: true, workerState: 'stopping' })).toBe(true)
    // One task decided does not release a later one still open.
    expect(owes({ presence: 'resting', decided: true }, null)).toBe(true)
  })

  it('counts every open task for chat deletion, cleanup, sleep and account switches', () => {
    const db = worker([{ presence: 'resting', decided: true }])
    expect(structuredWorkerOwesWork(db, RECORD)).toBe(true)
  })

  // A chat first read as ordinary would keep offering a copy that shows its worker instructions.
  it('knows a chat as a worker once a later Dispatch names it', () => {
    const opened = worker([null])
    const isWorkerChat = structuredWorkerChatLookup(
      () => opened,
      () => null
    )
    const later = { ...RECORD, sessionId: 'later-worker-chat' }
    expect(isWorkerChat(RECORD)).toBe(true)
    expect(isWorkerChat(later)).toBe(false)

    opened.db
      .prepare(
        "UPDATE worker_terminal_resources SET process_incarnation = ? WHERE id = 'resource_1'"
      )
      .run(structuredWorkerProcessIncarnation(later.sessionId))
    noteWorkerDispatchWritten(opened, 'dispatch_0')
    expect(isWorkerChat(later)).toBe(true)
    // A released worker's chat still holds its instructions.
    expect(isWorkerChat(RECORD)).toBe(true)
  })

  it('recognizes adopted worker chats keyed by assignee_orca_session_id with null process_incarnation', () => {
    const opened = worker([])
    const run = opened.runs.createRun({
      objective: 'adopted-objective',
      coordinatorHandle: 'term_coordinator_2',
      coordinatorPaneKey: 'tab_coordinator_2:22222222-2222-4222-8222-222222222222'
    })
    const task = opened.tasks.createTask({ spec: 'adopted-work', runId: run.id })
    const initialAdopted = { ...RECORD, sessionId: 'adopted-worker-initial' }
    opened.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_orca_session_id, process_incarnation, status)
         VALUES ('dispatch_adopted_1', ?, ?, ?, NULL, 'dispatched')`
      )
      .run(run.id, task.id, initialAdopted.sessionId)

    const isWorkerChat = structuredWorkerChatLookup(
      () => opened,
      () => null
    )
    const laterAdopted = { ...RECORD, sessionId: 'adopted-worker-later' }
    expect(isWorkerChat(initialAdopted)).toBe(true)
    expect(isWorkerChat(laterAdopted)).toBe(false)

    opened.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_orca_session_id, process_incarnation, status)
         VALUES ('dispatch_adopted_2', ?, ?, ?, NULL, 'dispatched')`
      )
      .run(run.id, task.id, laterAdopted.sessionId)
    noteWorkerDispatchWritten(opened, 'dispatch_adopted_2')
    expect(isWorkerChat(laterAdopted)).toBe(true)
  })

  // Publishing the chats of a host without the database looked for its file once per chat.
  it.each([100, 1000])('looks for the database once for a publication of %i chats', (count) => {
    let looked = 0
    const lookUp = structuredWorkerChatLookup(
      () => null,
      () => {
        looked += 1
        return null
      }
    )
    const chats = Array.from({ length: count }, (_, index) => ({
      ...RECORD,
      sessionId: `ordinary-${index}`
    }))
    expect(chats.some(lookUp)).toBe(false)
    expect(looked).toBe(1)
  })

  it('reads the workers of an opened database once for 1000 chats, without looking for it', () => {
    const opened = worker([null])
    const lookUp = structuredWorkerChatLookup(
      () => opened,
      () => {
        throw new Error('looked for an open database')
      }
    )
    let statements = 0
    const prepare = opened.db.prepare.bind(opened.db)
    opened.db.prepare = (sql) => {
      statements += 1
      return prepare(sql)
    }
    for (let index = 0; index < 1000; index += 1) {
      lookUp({ ...RECORD, sessionId: `ordinary-${index}` })
    }
    expect(statements).toBe(1)
  })
})
