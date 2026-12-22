import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { orchestrationCallerIdentity } from '../../../runs/run-scope'
import { resolveWorkerStartRun } from './worker-start-authority'
import {
  grantRunSender,
  listRunSenders,
  revokeRunSender,
  runSenderKey
} from '../../../../../../orchestration/db/runs/run-sender-grants'

const chat = { terminalHandle: 'term_chat', paneKey: 'pane-chat', orcaSessionId: null }
const other = { terminalHandle: 'term_other', paneKey: 'pane-other', orcaSessionId: null }
const connections: OrchestrationDb[] = []

afterEach(() => {
  for (const db of connections.splice(0)) {
    db.close()
  }
})

function setup(shared = false) {
  const db = new OrchestrationDb(':memory:')
  connections.push(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only these runtime members for a headless caller.
  const runtime = {
    getOrchestrationDb: () => db,
    getExternalConversationSeam: () => undefined,
    ensureStructuredAgentSessionHost: async () => undefined,
    getTerminalPaneKey: () => null
  } as unknown as OrcaRuntimeService
  const run = db.createRun({
    objective: 'chat-owned work',
    shared,
    coordinatorHandle: chat.terminalHandle,
    coordinatorPaneKey: chat.paneKey
  })
  const sender = orchestrationCallerIdentity(runtime, {
    handle: 'bot:dispatcher',
    paneKey: null,
    session: undefined
  })
  const start = (runId: string | undefined = run.id) =>
    resolveWorkerStartRun(runtime, {
      coordinator: sender,
      from: 'bot:dispatcher',
      callerSession: undefined,
      runId,
      objective: undefined,
      taskReferences: []
    }).bindRun().run.id
  return { db, run, sender, start }
}

it('lets a granted sender start workers in the chat-owned Run without taking it over', () => {
  const { db, run, sender, start } = setup()
  expect(start).toThrow(/run-grant-sender/)

  grantRunSender(db, db.getRun(run.id)!, chat, runSenderKey('bot:dispatcher'))
  expect(start()).toBe(run.id)
  const elsewhere = db.createRun({
    objective: 'another Run',
    coordinatorHandle: other.terminalHandle,
    coordinatorPaneKey: other.paneKey
  })
  expect(() => start(elsewhere.id)).toThrow(/run-grant-sender/)

  // The chat still coordinates and reads the inbox; the sender is bound to no Run.
  expect(db.getCoordinatedRun(chat, run.id)?.consumer_generation).toBe(run.consumer_generation)
  expect(db.getCurrentRunForCoordinator(sender)).toBeUndefined()

  // A new coordinator replaces the generation the grant was made under.
  db.bindRun({
    runId: run.id,
    coordinatorHandle: other.terminalHandle,
    coordinatorPaneKey: other.paneKey
  })
  expect(start).toThrow(/run-grant-sender/)
  expect(listRunSenders(db, db.getRun(run.id)!)).toEqual([
    { sender: 'bot:dispatcher', current: false }
  ])

  grantRunSender(db, db.getRun(run.id)!, other, runSenderKey('bot:dispatcher'))
  expect(start()).toBe(run.id)
  expect(revokeRunSender(db, run.id, runSenderKey('bot:dispatcher'))).toBe(true)
  expect(start).toThrow(/run-grant-sender/)
})

it('lapses a shared Run grant when its granting coordinator leaves', () => {
  const { db, run, start } = setup(true)
  db.bindRun({
    runId: run.id,
    coordinatorHandle: other.terminalHandle,
    coordinatorPaneKey: other.paneKey
  })
  grantRunSender(db, db.getRun(run.id)!, chat, runSenderKey('bot:dispatcher'))
  expect(start()).toBe(run.id)

  const next = db.createRun({
    objective: 'next',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  db.bindRun({
    runId: next.id,
    coordinatorHandle: chat.terminalHandle,
    coordinatorPaneKey: chat.paneKey
  })
  expect(db.getCoordinatedRun(other, run.id)?.id).toBe(run.id)
  expect(start).toThrow(/run-grant-sender/)

  // Rejoining does not revive the grant; it needs a new run-grant-sender.
  db.bindRun({
    runId: run.id,
    coordinatorHandle: chat.terminalHandle,
    coordinatorPaneKey: chat.paneKey
  })
  expect(db.getCoordinatedRun(chat, run.id)?.id).toBe(run.id)
  expect(start).toThrow(/run-grant-sender/)
})
