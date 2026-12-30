// A worker's report after another turn left its handoff open, so the sending bot waited forever.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { readBotTurnRequests } from './bot-turn-requests'

const SENDER_CHAT = testOrcaSessionId('00000001')
const HOME_CHAT = testOrcaSessionId('00000002')
const OTHER_CHAT = testOrcaSessionId('00000003')
const HANDOFF = 'msg_handoff'
let db: OrchestrationDb
const gardenRun = () =>
  db.runs.createRun({ objective: 'Garden', coordinatorHandle: null, coordinatorPaneKey: null })
const notice = (messageId: string) => ({
  from: { kind: 'agent', orchestration: { message: 'mail-notice', messages: [{ messageId }] } }
})

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  db.botRequests.admitBotRequest({
    rootKey: HANDOFF,
    fromBotId: 'sender',
    toBotId: 'home',
    purpose: 'handoff',
    depth: 0,
    record: '{}',
    message: {
      id: HANDOFF,
      from: `orca_session_id:${SENDER_CHAT}`,
      to: `orca_session_id:${HOME_CHAT}`,
      subject: 'Tidy the seed list',
      type: 'handoff'
    }
  })
})
afterEach(() => db.close())

function workerReport(startedBy = HOME_CHAT, from?: string): string {
  const dispatchId = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: startedBy },
    maxDepth: 5,
    taskSpec: 'Tidy',
    taskRunId: gardenRun().id,
    startOptions: {},
    handoffMessageId: HANDOFF
  }).dispatch.id
  return db.messages.insertMessage({
    from: from ?? `dispatch:${dispatchId}`,
    to: `orca_session_id:${HOME_CHAT}`,
    subject: 'done',
    type: 'worker_done',
    payload: JSON.stringify({ dispatchId })
  }).id
}

/** The handoff's turn, the owner's turn in between, then the turn the report woke. */
function requestsOfReportTurn(reportId: string, botId = 'home') {
  const rows = [notice(HANDOFF), {}, notice(reportId)].flatMap((mail, at) => [
    { itemId: `m${at}`, sequence: 2 * at, body: { kind: 'message', blocks: [], ...mail } },
    {
      itemId: `t${at}`,
      sequence: 2 * at + 1,
      body: { kind: 'turn', turnId: `p${at}`, state: 'completed', userItemId: `m${at}` }
    }
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields read here.
  const reads = {
    turnAttribution: async () => ({ messages: [rows[4]] }),
    operationWindow: async () => ({ complete: true, snapshot: { items: rows, submissions: [] } })
  } as unknown as Parameters<typeof readBotTurnRequests>[1]
  const turn = { botId, sessionId: HOME_CHAT, turnId: 'p2', reportFallback: true }
  return readBotTurnRequests(db, reads, turn)
}

it('finds the handoff a worker reports on after the owner took a turn in between', async () => {
  const { requestIds, wokenParentIds } = await requestsOfReportTurn(workerReport())
  expect(requestIds).toEqual([HANDOFF])
  // Not a child's wake: pending follow-up mail still defers it, as without the turn in between.
  expect([...wokenParentIds]).toEqual([])
})

it('never lets another chat, bot or sender reach the handoff through a report', async () => {
  const spoofed = workerReport(HOME_CHAT, `orca_session_id:${OTHER_CHAT}`)
  const otherChat = await requestsOfReportTurn(workerReport(OTHER_CHAT))
  const otherBot = await requestsOfReportTurn(workerReport(), 'sender')
  const stranger = await requestsOfReportTurn(spoofed)
  expect([otherChat, otherBot, stranger].map((result) => result.requestIds)).toEqual([[], [], []])
})
