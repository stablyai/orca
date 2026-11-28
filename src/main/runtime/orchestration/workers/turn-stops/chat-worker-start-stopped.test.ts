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
        "INSERT INTO worker_dispatches (dispatch_id, state, updated_at) VALUES (?, 'start_unknown', ?)"
      )
      .run(dispatchId, new Date().toISOString())
    // A start Orca could not confirm leaves its Dispatch pending.
    db.db.prepare("UPDATE dispatch_contexts SET status = 'pending' WHERE id = ?").run(dispatchId)
  }
  const failure = agentSessionFailureFact(
    options.kind ?? 'hostStopped',
    providerDetail ? { detail: { text: providerDetail, audience: 'person' } } : {}
  )
  const words = agentSessionFailureWords(failure, { agentName: 'Claude', surface: 'row' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the error read uses only these fields.
  const snapshot = {
    items: [
      {
        itemId: 'turn-1',
        body: { kind: 'turn', turnId: 't1', state: 'completed', outcome: 'failure' }
      },
      { itemId: 'status-1', body: { kind: 'status', tone: 'error', ...words } }
    ],
    submissions: []
  } as unknown as AgentJournalSnapshot
  await escalateChatWorkerError(
    {
      sessionId: SESSION,
      agent: 'claude',
      kind: 'turn',
      id: 'turn-1',
      outcome: 'failure',
      read: async () => snapshot
    },
    {
      getDb: () => db,
      notify: () => {},
      isWaitingForMail: () => false,
      ...(machineName === undefined ? {} : { machineName: () => machineName })
    }
  )
  const [mail] = db.getUnreadRunMailbox(run.id, 10, ['escalation'])
  return {
    body: mail?.body ?? '',
    payload: JSON.parse(mail?.payload ?? '{}'),
    state: db.getWorkerDispatch(dispatchId)?.state
  }
}

const UNKNOWN = "It was starting on M4 Air. Orca could not tell why it didn't finish."

it('names this computer when a start never finished, and claims no cause it was not given', async () => {
  const { body, payload } = await stoppedStart('M4 Air')
  expect(body).toContain('Error: Claude never finished starting, so Orca stopped it.')
  expect(body).toContain("It was starting on M4 Air. Orca could not tell why it didn't finish.")
  expect(payload).toMatchObject({ failureKind: 'hostStopped', computer: 'M4 Air' })
  for (const guess of ['busy', 'keychain', 'load', 'signed in']) {
    expect(body.toLowerCase()).not.toContain(guess)
  }
})

it('says "this computer" when the machine has no name', async () => {
  for (const name of ['', '   ', undefined]) {
    const { body, payload } = await stoppedStart(name)
    expect(body).toContain(
      "It was starting on this computer. Orca could not tell why it didn't finish."
    )
    expect(payload).toMatchObject({ computer: 'this computer' })
  }
})

it("keeps the agent's details as details: Orca still could not tell why", async () => {
  // Words the agent wrote on its way down, whether an explanation or incidental stderr, are shown
  // as the agent's own; they never stand in for a cause Orca established.
  for (const detail of [
    'fixture: adapter crashed during handshake',
    'npm WARN deprecated fixture-package@1.0.0'
  ]) {
    const { body } = await stoppedStart('M4 Air', detail)
    expect(body).toContain(`${UNKNOWN}\nDetails from the agent: ${detail}`)
  }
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
