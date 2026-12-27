import { afterEach, beforeEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { rebindRestartedWorkerTerminal } from '../../db/worker-dispatch/worker-restart-resume'
import { prepareWorkerQuestionLink } from '../../../rpc/methods/orchestration/worker/start/worker-question-link'
import type { QuestionReconciler } from './question-reconciler'
import { startRestingQuestionReconciler } from './question-reconciler.test-fixture'

const TAKER = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const WORKER = 'term_worker'
const RESUMED = 'term_resumed'

let db: OrchestrationDb
let working: Set<string>
let told: string[]
let reconciler: QuestionReconciler
let stop: () => void

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  working = new Set([WORKER])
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
      terminal: (handle) => ({
        ptyId: `pty_${handle}`,
        paneKeys: [],
        asking: false,
        awaitsPerson: false,
        takesInput: false,
        working: working.has(handle)
      })
    }
  ))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    await reconciler.settled()
  }
}

/** A bot takes another bot's question and starts a worker without `--for`, then ends its turn. */
function takeQuestionAndStartWorker(): { questionId: string; dispatchId: string } {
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
  const questionId = admitted.message.id
  db.inbox.markAsRead([questionId], { kind: 'session', sessionId: TAKER })
  const { linkedParams } = prepareWorkerQuestionLink(
    db,
    { spec: 'review', from: '' },
    {
      address: `orca_session_id:${TAKER}`,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: TAKER
    }
  )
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
    forMessageId: linkedParams.forQuestion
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

it('tells the asker when a lost worker resumes in another terminal and rests there', async () => {
  const { questionId, dispatchId } = takeQuestionAndStartWorker()
  attachWorker(dispatchId)
  await settle()
  expect(told).toEqual([])

  expect(
    rebindRestartedWorkerTerminal(db, {
      dispatchId,
      handle: RESUMED,
      paneKey: 'pane_resumed',
      processIncarnation: 'inc_resumed'
    })
  ).toBe(true)
  await settle()
  expect(told).toEqual([questionId])
})
