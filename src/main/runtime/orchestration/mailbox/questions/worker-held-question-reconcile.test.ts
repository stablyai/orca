import { afterEach, beforeEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import {
  linkActiveDispatchToQuestion,
  prepareWorkerQuestionLink
} from '../../../rpc/methods/orchestration/worker/start/worker-question-link'
import { replyFollowUp } from '../../../rpc/methods/orchestration/messaging/reply-follow-up'
import {
  TerminalWorkerRestartResume,
  type TerminalWorkerRestartResumeDeps
} from '../../workers/restart-resume/terminal-worker-restart-resume'
import type { MailTaker } from '../../db/messages/mail-taker'
import type { QuestionReconciler } from './question-reconciler'
import { startRestingQuestionReconciler } from './question-reconciler.test-fixture'

const TAKER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const WORKER = 'term_worker'
const RESUMED = 'term_resumed'
const CALLER = {
  address: `orca_session_id:${TAKER}`,
  terminalHandle: 'term_taker',
  paneKey: null,
  orcaSessionId: TAKER
}

let db: OrchestrationDb
let working: Set<string>
let unreadable: Set<string>
let told: string[]
let reconciler: QuestionReconciler
let stop: () => void

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  working = new Set([WORKER])
  unreadable = new Set()
  told = []
  listen()
})
afterEach(() => {
  stop()
  db.close()
})

function listen(): void {
  ;({ reconciler, stop } = startRestingQuestionReconciler(
    db,
    async () => (notice) => {
      told.push(notice.messageId)
      return 'told'
    },
    {
      terminal: (handle) =>
        unreadable.has(handle)
          ? null
          : {
              ptyId: `pty_${handle}`,
              paneKeys: [],
              asking: false,
              awaitsPerson: false,
              takesInput: false,
              working: working.has(handle)
            }
    }
  ))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    await reconciler.settled()
  }
}

function takeQuestion(taker: MailTaker = { kind: 'session', sessionId: TAKER }): string {
  const admitted = db.botRequests.admitBotRequest({
    rootKey: 'root',
    fromBotId: 'asker',
    toBotId: 'taker',
    purpose: 'question',
    depth: 1,
    record: '{}',
    message: {
      from: 'orca_session_id:asker',
      to: `orca_session_id:${TAKER}`,
      subject: 'Review this branch',
      type: 'question'
    }
  })
  if (admitted.kind !== 'sent') {
    throw new Error('the question was not sent')
  }
  db.inbox.markAsRead([admitted.message.id], taker)
  return admitted.message.id
}

/** A bot takes another bot's question and starts a worker without `--for`, then ends its turn. */
function takeQuestionAndStartWorker(): { questionId: string; dispatchId: string } {
  const questionId = takeQuestion()
  const { linkedParams } = prepareWorkerQuestionLink(db, { spec: 'review', from: '' }, CALLER)
  const run = db.runs.createRun({
    objective: 'review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: TAKER
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: TAKER },
    maxDepth: 3,
    taskSpec: 'review',
    taskRunId: run.id,
    startOptions: {},
    forMessageId: linkedParams.forQuestion,
    questionInferred: linkedParams.questionInferred
  })
  return { questionId, dispatchId: dispatch.id }
}

function attachWorker(dispatchId: string): void {
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId,
    handle: WORKER,
    paneKey: 'pane_worker',
    processIncarnation: 'inc_worker',
    worktreeId: 'wt_review',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatchId)
}

it('tells the asker once when the worker started for its question fails, also after a restart', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  await settle()
  expect(told).toEqual([])

  stop()
  listen()
  await settle()
  expect(told).toEqual([])

  db.dispatchCompletion.failDispatch(dispatchId, 'worker exited', { workerProcessExited: true })
  await settle()
  expect(told).toEqual([questionId])
})

it('tells the asker when the start ends unknown with no worker attached', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  await settle()
  expect(told).toEqual([])

  db.workerDispatches.markWorkerStartUnknown(dispatchId, 'accepted', 'no terminal')
  await settle()
  expect(told).toEqual([questionId])
})

it('tells the asker once when the connection to a working worker drops', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  await settle()
  expect(told).toEqual([])

  unreadable.add(WORKER)
  reconciler.ptyChanged(`pty_${WORKER}`)
  await settle()
  expect(told).toEqual([questionId])
})

/** A restart takes the worker's terminal and its agent resumes in another one, idle at first. */
async function resumeElsewhere(
  dispatchId: string,
  presence: 'working' | 'resting',
  sendPrompt: TerminalWorkerRestartResumeDeps['sendPrompt']
): Promise<void> {
  const session = {
    agent: 'codex',
    providerSession: { key: 'session_id', id: 'thread-1' },
    connectionId: null
  }
  db.db
    .prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?')
    .run(JSON.stringify(session), dispatchId)
  db.db
    .prepare('INSERT INTO worker_presence (dispatch_id, presence, generation) VALUES (?, ?, 1)')
    .run(dispatchId, presence)
  const resume = new TerminalWorkerRestartResume({
    getDb: () => db,
    resumeWorkOnRestart: () => true,
    reopen: async () => ({ handle: RESUMED }),
    terminalAuthority: () => ({ paneKey: 'pane_resumed', processIncarnation: 'inc_resumed' }),
    handleForPane: () => RESUMED,
    paneConversation: () => 'own',
    paneSessions: () => [],
    waitForAgentReady: async () => true,
    sendPrompt,
    reportContinueWithheld: async () => undefined,
    closeTerminal: async () => undefined,
    decideHeldRest: () => undefined,
    reportResting: async () => undefined,
    offersChanged: () => undefined,
    setTimer: () => ({ cancel: () => undefined })
  })
  expect(resume.holdForReopen(dispatchId, () => undefined)).toBe(true)
  unreadable.add(WORKER)
  resume.settleStartup()
  await settle()
  expect(db.dispatches.getDispatchContextById(dispatchId)?.assignee_handle).toBe(RESUMED)
}

it('waits for the turn a resumed worker continues in its new terminal', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  await settle()

  await resumeElsewhere(dispatchId, 'working', async () => true)
  expect(told).toEqual([])
  working.add(RESUMED)
  reconciler.terminalChanged(`terminal:${RESUMED}`, true)
  await settle()
  expect(told).toEqual([])

  working.delete(RESUMED)
  reconciler.terminalChanged(`terminal:${RESUMED}`, false)
  await settle()
  expect(told).toEqual([questionId])
})

it.each([
  { presence: 'resting', sent: true },
  { presence: 'working', sent: false },
  { presence: 'working', sent: 'unobserved' }
] as const)(
  'tells the asker once when a $presence worker resumes and no turn follows ($sent)',
  async ({ presence, sent }) => {
    const { questionId, dispatchId } = takeQuestionAndStartWorker()
    attachWorker(dispatchId)
    await settle()
    expect(told).toEqual([])

    await resumeElsewhere(dispatchId, presence, async () => sent)
    expect(told).toEqual([questionId])
  }
)

it('gives an inferred link up for an explicit one, and tells the asker it left', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  const named = takeQuestion({ kind: 'terminal', handle: CALLER.terminalHandle })
  // The second question's taker works, so only the replaced link can decide the first one's.
  working.add(CALLER.terminalHandle)
  await settle()
  expect(told).toEqual([])

  expect(linkActiveDispatchToQuestion(db, dispatchId, named, CALLER).linked).toBe(true)
  await settle()
  expect(told).toEqual([questionId])
  working.delete(CALLER.terminalHandle)
  reconciler.terminalChanged(`terminal:${CALLER.terminalHandle}`, false)
  await settle()
  expect(told).toEqual([questionId])

  const later = takeQuestion()
  expect(linkActiveDispatchToQuestion(db, dispatchId, later, CALLER).linked).toBe(false)
})

it('names a finished worker’s own open question on its report, only to the chat that took it', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  takeQuestion()
  db.dispatchCompletion.completeDispatch(dispatchId)
  const report = db.messages.insertMessage({
    from: `dispatch:${dispatchId}`,
    to: `orca_session_id:${TAKER}`,
    subject: 'Reviewed',
    type: 'worker_done'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker report's follow-up reads only the database.
  const runtime = {} as never
  const shownTo = (sessionId: typeof TAKER) =>
    replyFollowUp(runtime, db, report, {
      party: {
        address: `orca_session_id:${sessionId}`,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: sessionId
      },
      sessionId
    })?.openQuestion?.id

  expect(shownTo(TAKER)).toBe(questionId)
  expect(shownTo(testOrcaSessionId('33333333-3333-4333-8333-333333333333'))).toBeUndefined()

  db.botRequestOutcomes.recordBotRequestOutcome(questionId, 'answered')
  expect(shownTo(TAKER)).toBeUndefined()
})
