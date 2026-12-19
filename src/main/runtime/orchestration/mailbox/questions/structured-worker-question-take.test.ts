import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { callerMailTaker, getQuestionTaker } from '../../db/messages/mail-taker'
import { sessionPartyFromWorkerIdentity } from '../../addressing/orchestration-party'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { reconcileQuestions } from './question-reconcile'
import { readQuestionPartyFacts, type QuestionPartyReads } from './question-party-facts'

const LEAD = testOrcaSessionId('00000000-0000-4000-8000-0000000000a1')

describe('a question a chat-mode worker takes by checking mail', () => {
  let db: OrchestrationDb
  let leadRunning: boolean
  let questionId: string

  const reads: QuestionPartyReads = {
    liveSession: (root) => root,
    chatRunning: async (sessionId) => sessionId === LEAD && leadRunning,
    chatReceiving: () => null,
    chatHandingOver: () => false,
    // As the runtime reads it: a structured worker's handle names no terminal.
    terminal: () => null,
    terminalHandingOver: () => false,
    shellOpen: () => false
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const runId = db.createRun({
      objective: 'lead',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: null
    }).id
    const task = db.createTask({ spec: 'child', runId })
    const child = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    }).dispatch.id
    db.markWorkerDispatchReady(child)
    questionId = db.createQuestion({
      runId,
      dispatchId: child,
      askerHandle: 'term_child',
      question: 'A or B?'
    }).message.id
    // The caller a structured worker's `check` resolves to: its minted handle and its chat.
    const lead = sessionPartyFromWorkerIdentity(
      LEAD,
      { handle: 'structworker_lead', paneKey: 'tab-lead:leaf-lead' },
      false
    )!
    db.markAsRead([questionId], callerMailTaker(lead))
  })
  afterEach(() => db.close())

  async function told(): Promise<string[]> {
    const taker = getQuestionTaker(db, questionId)!
    const facts = await readQuestionPartyFacts(db, reads, [taker])
    return reconcileQuestions(db, facts, () => 'told', taker).map((notice) => notice.messageId)
  }

  it('holds the question while the worker chat turn runs, and tells once it stops', async () => {
    leadRunning = true
    expect(await told()).toEqual([])
    leadRunning = false
    expect(await told()).toEqual([questionId])
  })
})
