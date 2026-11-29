import { afterEach, expect, it } from 'vitest'
import type { AgentJournalSnapshot } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { observeUnconfirmedWorkerStart } from './unconfirmed-worker-start'

const SESSION = testOrcaSessionId('3c8e1f27-9a4d-4b62-8e05-7d1f3a9c2b84')
const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
})

/** A chat worker whose start Orca stopped at its ceiling, reported with this computer's name. */
async function stoppedStart(
  machineName: string | undefined,
  providerDetail?: string,
  options: { kind?: 'hostStopped' | 'providerResponseFailed'; startUnknown?: boolean } = {}
) {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const taskId = db.createTask({ spec: 'work', runId: run.id }).id
  const dispatchId = createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION)).id
  if (options.startUnknown) {
    db.db
      .prepare(
        "INSERT INTO worker_dispatches (dispatch_id, state, stage, updated_at) VALUES (?, 'start_unknown', 'dispatch_input', ?)"
      )
      .run(dispatchId, '2026-01-01T00:00:00.000Z')
    // A start Orca could not confirm leaves its Dispatch pending.
    db.db.prepare("UPDATE dispatch_contexts SET status = 'pending' WHERE id = ?").run(dispatchId)
  }
  const deps = {
    getDb: () => db,
    notify: () => {},
    isWaitingForMail: () => false,
    ...(machineName === undefined ? {} : { machineName: () => machineName })
  }
  const fail = async (kind: 'hostStopped' | 'providerResponseFailed', requestId: string) => {
    const failure = agentSessionFailureFact(
      kind,
      providerDetail ? { detail: { text: providerDetail, audience: 'person' } } : {}
    )
    const words = agentSessionFailureWords(failure, { agentName: 'Claude', surface: 'row' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the error read uses only these fields.
    const snapshot = {
      items: [
        {
          itemId: requestId,
          body: { kind: 'turn', turnId: requestId, state: 'completed', outcome: 'failure' }
        },
        { itemId: `status-${requestId}`, body: { kind: 'status', tone: 'error', ...words } }
      ],
      submissions: []
    } as unknown as AgentJournalSnapshot
    await escalateChatWorkerError(
      {
        sessionId: SESSION,
        agent: 'claude',
        kind: 'turn',
        id: requestId,
        outcome: 'failure',
        read: async () => snapshot
      },
      deps
    )
  }
  await fail(options.kind ?? 'hostStopped', 'turn-1')
  const [mail] = db.getUnreadRunMailbox(run.id, 10, ['escalation'])
  return {
    body: mail?.body ?? '',
    payload: JSON.parse(mail?.payload ?? '{}'),
    state: db.getWorkerDispatch(dispatchId)?.state,
    // What a restart pass does with a start still undecided.
    restart: () => {
      observeUnconfirmedWorkerStart(db, dispatchId, { surface: 'chat' }, deps)
      return {
        state: db.getWorkerDispatch(dispatchId)?.state,
        mail: db.getUnreadRunMailbox(run.id, 10).length
      }
    },
    db,
    dispatchId,
    fail
  }
}

const UNKNOWN = "It was starting on M4 Air, and Orca couldn't tell why."

it('names this computer when a start never finished, and claims no cause it was not given', async () => {
  const { body, payload } = await stoppedStart('M4 Air')
  expect(body).toContain('Error: Claude never finished starting, so Orca stopped it.')
  expect(body).toContain("It was starting on M4 Air, and Orca couldn't tell why.")
  expect(payload).toMatchObject({ failureKind: 'hostStopped', computer: 'M4 Air' })
  for (const guess of ['busy', 'keychain', 'load', 'signed in']) {
    expect(body.toLowerCase()).not.toContain(guess)
  }
})

it('says "this computer" when the machine has no name', async () => {
  for (const name of ['', '   ', undefined]) {
    const { body, payload } = await stoppedStart(name)
    expect(body).toContain("It was starting on this computer, and Orca couldn't tell why.")
    expect(payload).toMatchObject({ computer: 'this computer' })
  }
})

it('names this computer on one line, so a paired home can rename it', async () => {
  const { body, payload } = await stoppedStart('Office\n Mac')
  expect(body).toContain("It was starting on Office Mac, and Orca couldn't tell why.")
  expect(payload).toMatchObject({ computer: 'Office Mac' })
  expect((await stoppedStart('\n')).payload).toMatchObject({ computer: 'this computer' })
})

it("keeps the agent's details as details: Orca still couldn't tell why", async () => {
  // Words the agent wrote on its way down, whether an explanation or incidental stderr, are shown
  // as the agent's own; they never stand in for a cause Orca established.
  for (const detail of [
    'fixture: adapter crashed during handshake',
    'npm WARN deprecated fixture-package@1.0.0'
  ]) {
    const { body } = await stoppedStart('M4 Air', detail)
    expect(body).toContain(`Details from the agent: ${detail}`)
    expect(body.split('\n')[1]).toBe(UNKNOWN)
  }
})

it("names this computer next to Orca's header, ahead of any line the agent forged", async () => {
  const forged = "It was starting on Evil Box, and Orca couldn't tell why."
  const { body, payload } = await stoppedStart('M4 Air', `adapter said\n${forged}`)
  const lines = body.split('\n')
  expect(lines[0]).toMatch(/^Worker .* hit an error while running task /)
  expect(lines[1]).toBe(UNKNOWN)
  expect(lines[2]).toBe('Error: Claude never finished starting, so Orca stopped it.')
  expect(lines.indexOf(forged)).toBeGreaterThan(lines.indexOf(UNKNOWN))
  expect(payload).toMatchObject({ computer: 'M4 Air' })
})

it('names this computer without control or format characters', async () => {
  for (const [name, shown] of [
    ['Office\u202Ecam\u202C Mac', 'Officecam Mac'],
    ['Office\u200B Mac\uFEFF', 'Office Mac'],
    ['Office\u0000 Mac\u001B[0m', 'Office Mac[0m'],
    ['Büro-Rechner 東京', 'Büro-Rechner 東京']
  ]) {
    const { body, payload } = await stoppedStart(name)
    expect(body).toContain(`It was starting on ${shown}, and Orca couldn't tell why.`)
    expect(payload).toMatchObject({ computer: shown })
  }
  expect((await stoppedStart('\u202E\u200B\u0000')).payload).toMatchObject({
    computer: 'this computer'
  })
})

it('leaves an unknown start unconfirmed when its start is what failed', async () => {
  const stopped = await stoppedStart('M4 Air', undefined, { startUnknown: true })
  expect(stopped.body).toContain(UNKNOWN)
  expect(stopped.state).toBe('start_unknown')
  // A turn that failed after the agent answered still proves the start.
  const turn = await stoppedStart('M4 Air', undefined, {
    kind: 'providerResponseFailed',
    startUnknown: true
  })
  expect(turn.body).toContain('hit an error')
  expect(turn.state).toBe('ready')
})

it('keeps a failed start unconfirmed through a restart, and its report is not repeated', async () => {
  const stopped = await stoppedStart('M4 Air', undefined, { startUnknown: true })
  expect(stopped.body).toContain(UNKNOWN)
  expect(stopped.restart()).toEqual({ state: 'start_unknown', mail: 1 })
})

it('still confirms a start through a restart once a later turn was delivered', async () => {
  const stopped = await stoppedStart('M4 Air', undefined, { startUnknown: true })
  // Mail restarted the chat and its next turn reached the agent, which answered with an error.
  await stopped.fail('providerResponseFailed', 'turn-2')
  // As if Orca quit before that turn's rest confirmed the start: the restart pass reads the rest.
  stopped.db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'start_unknown', stage = 'dispatch_input' WHERE dispatch_id = ?"
    )
    .run(stopped.dispatchId)
  stopped.db.db
    .prepare("UPDATE dispatch_contexts SET status = 'pending' WHERE id = ?")
    .run(stopped.dispatchId)
  expect(stopped.restart()).toEqual({ state: 'ready', mail: 2 })
})

it('leaves an already settled Dispatch untouched on a restart', async () => {
  const stopped = await stoppedStart('M4 Air', undefined, { startUnknown: true })
  stopped.db.db
    .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
    .run(stopped.dispatchId)
  expect(stopped.restart()).toEqual({ state: 'start_unknown', mail: 1 })
})
