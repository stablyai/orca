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
async function stoppedStart(machineName: string | undefined, providerDetail?: string) {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const taskId = db.createTask({ spec: 'work', runId: run.id }).id
  createRootDispatch(db, taskId, formatOrcaSessionAddress(SESSION))
  const failure = agentSessionFailureFact(
    'hostStopped',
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
  return { body: mail?.body ?? '', payload: JSON.parse(mail?.payload ?? '{}') }
}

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

it("leaves the reason to the agent's own words when the failure carried some", async () => {
  const { body } = await stoppedStart('M4 Air', 'fixture: adapter crashed during handshake')
  expect(body).toContain('It was starting on M4 Air.\n')
  expect(body).not.toContain('could not tell why')
  expect(body).toContain('fixture: adapter crashed during handshake')
})
