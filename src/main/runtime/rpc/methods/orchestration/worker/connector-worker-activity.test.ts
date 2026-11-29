// A worker's chat session is read only where its chat's usage limit could be named: every running
// worker of the conversation idle, with nothing under it, and none on a paired server.
import { expect, it, vi } from 'vitest'
import type { FleetDurableWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { withChatSessions, type ConnectorWorkerRead } from './connector-worker-activity'

const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'

function dbReads() {
  const db = {
    getWorkerDispatch: vi.fn(() => null),
    getDispatchContextById: vi.fn(() => null),
    getWorkerTerminalResourceByHandle: vi.fn(() => null)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity lookup reads only these
  const typed = db as unknown as OrchestrationDb
  return { db: typed, calls: () => db.getWorkerDispatch.mock.calls.length }
}

function worker(
  extra: {
    handle?: string | null
    local?: boolean
    state?: ConnectorWorkerRead['facts']['state']
    activity?: ConnectorWorkerRead['facts']['activity']
    helpersRunning?: boolean
    known?: string | null
  } = {}
): ConnectorWorkerRead {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity lookup reads only the handle
  const durable = { agentTerminalHandle: extra.handle ?? null } as FleetDurableWorker
  return {
    facts: {
      state: extra.state ?? 'working',
      activity: extra.activity ?? 'done',
      pendingQuestion: false,
      helpersRunning: extra.helpersRunning ?? false,
      chatSessionId: extra.known ?? null
    },
    local: extra.local ?? true,
    dispatchId: 'dispatch',
    durable
  }
}

const sessions = (group: readonly ConnectorWorkerRead[]) =>
  group.map(({ facts }) => facts.chatSessionId)

it('reads each idle local chat worker its session', () => {
  const { db } = dbReads()
  const group = [
    worker({ handle: `orca_session_id:${SESSION_A}` }),
    worker({ handle: `orca_session_id:${SESSION_B}` })
  ]
  withChatSessions(db, group)
  expect(sessions(group)).toEqual([SESSION_A, SESSION_B])
})

it('projects no session for a conversation with a worker on a paired server, and reads none', () => {
  const { db, calls } = dbReads()
  const group = [worker({ handle: null }), worker({ handle: null, local: false })]
  withChatSessions(db, group)
  expect(sessions(group)).toEqual([null, null])
  expect(calls()).toBe(0)
})

it('reads nothing while a worker works, is unverifiable or has helpers running', () => {
  for (const busy of [
    worker({ activity: 'working' }),
    worker({ state: 'unverifiable' }),
    worker({ helpersRunning: true })
  ]) {
    const { db, calls } = dbReads()
    const group = [worker({ handle: null, known: SESSION_A }), busy]
    withChatSessions(db, group)
    // A session the activity read already resolved is not kept for a limit it can't name.
    expect(sessions(group)).toEqual([null, null])
    expect(calls()).toBe(0)
  }
})

it('reads no worker after one with no chat here, such as a terminal worker', () => {
  const { db, calls } = dbReads()
  const group = [worker({ handle: 'term_1' }), worker({ handle: null })]
  withChatSessions(db, group)
  expect(sessions(group)).toEqual([null, null])
  expect(calls()).toBe(0)
})

it('reads an idle worker the store cannot place once, not on every poll', () => {
  const db = {
    getWorkerDispatch: vi.fn(() => null),
    getDispatchContextById: vi.fn(() => null),
    getWorkerTerminalResourceByHandle: vi.fn(() => null)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity lookup reads only these
  const typed = db as unknown as OrchestrationDb
  for (let poll = 0; poll < 3; poll += 1) {
    // A row naming no handle, then one whose structured handle has no identity in memory.
    const unnamed = [worker({ handle: null })]
    const uncached = [{ ...worker({ handle: 'structworker_not-in-memory' }), dispatchId: 'other' }]
    withChatSessions(typed, unnamed)
    withChatSessions(typed, uncached)
    expect(sessions([...unnamed, ...uncached])).toEqual([null, null])
  }
  expect(db.getWorkerDispatch).toHaveBeenCalledTimes(1)
  expect(db.getDispatchContextById).toHaveBeenCalledTimes(1)
  expect(db.getWorkerTerminalResourceByHandle).toHaveBeenCalledTimes(1)
})
