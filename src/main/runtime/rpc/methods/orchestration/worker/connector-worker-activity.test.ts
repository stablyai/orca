// A worker's chat session is kept only where its chat's usage limit could be named: every running
// worker of the conversation idle, with nothing under it, and none on a paired server. It is taken
// from what the read already holds, with no database read.
import { afterEach, expect, it } from 'vitest'
import type { FleetDurableWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { withChatSessions, type ConnectorWorkerRead } from './connector-worker-activity'

const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'
const HELD = 'structworker_held'

afterEach(() => structuredWorkerIdentities.forget(HELD))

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
    durable
  }
}

const sessions = (group: readonly ConnectorWorkerRead[]) =>
  group.map(({ facts }) => facts.chatSessionId)

it('keeps each idle local chat worker its session', () => {
  const group = [
    worker({ handle: `orca_session_id:${SESSION_A}` }),
    worker({ handle: `orca_session_id:${SESSION_B}` })
  ]
  withChatSessions(group)
  expect(sessions(group)).toEqual([SESSION_A, SESSION_B])
})

it('projects no session for a conversation with a worker on a paired server', () => {
  const group = [worker({ handle: null }), worker({ handle: null, local: false })]
  withChatSessions(group)
  expect(sessions(group)).toEqual([null, null])
})

it('keeps none while a worker works, is unverifiable or has helpers running', () => {
  for (const busy of [
    worker({ activity: 'working' }),
    worker({ state: 'unverifiable' }),
    worker({ helpersRunning: true })
  ]) {
    const group = [worker({ handle: null, known: SESSION_A }), busy]
    withChatSessions(group)
    // A session the activity read already resolved is not kept for a limit it can't name.
    expect(sessions(group)).toEqual([null, null])
  }
})

it('keeps none after a worker with no chat here, such as a terminal worker', () => {
  const group = [worker({ handle: 'term_1' }), worker({ handle: null })]
  withChatSessions(group)
  expect(sessions(group)).toEqual([null, null])
})

it("takes a structured worker's session from memory, and keeps the one the activity read found", () => {
  structuredWorkerIdentities.register({
    handle: HELD,
    sessionId: SESSION_A,
    agent: 'claude',
    paneKey: 'pane',
    processIncarnation: 'incarnation',
    worktreeId: 'worktree',
    hostScope: { kind: 'local', hostId: 'local' }
  })
  const group = [worker({ handle: HELD }), worker({ handle: null, known: SESSION_B })]
  withChatSessions(group)
  expect(sessions(group)).toEqual([SESSION_A, SESSION_B])
})

// With no database read, a worker this process can't place in memory names no limit: the thread
// shows the line it shows today.
it('keeps none for a row naming no handle, or a structured handle not in memory', () => {
  for (const unplaced of [worker({ handle: null }), worker({ handle: 'structworker_not-held' })]) {
    const group = [unplaced, worker({ handle: `orca_session_id:${SESSION_B}` })]
    withChatSessions(group)
    expect(sessions(group)).toEqual([null, null])
  }
})
