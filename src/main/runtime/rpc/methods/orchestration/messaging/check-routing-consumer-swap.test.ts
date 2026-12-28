import { afterEach, expect, it, vi } from 'vitest'
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import {
  createRootDispatch,
  reattachDispatchConsumer
} from '../../../../orchestration/db/root-dispatch-test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

// A check files its reader's owner answers under the Run it reads and routes them page by page, yielding
// between pages. A consumer that takes the mailbox over in a yield must not get the rest of them.
const harness = createOrchestrationRpcHarness()
afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

const MAIL = ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1

// Answers to questions the reader asked in another Run reach it as direct mail there.
function answersTo(db: ReturnType<typeof harness.setup>['db'], handle: string): void {
  const { id: runId } = db.runs.createRun({
    objective: 'Asked here',
    coordinatorHandle: 'term_other',
    coordinatorPaneKey: 'tab_other:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  })
  for (let index = 0; index < MAIL; index++) {
    db.messages.insertMessage({
      from: QUESTION_MAIL_SENDER,
      to: handle,
      runId,
      subject: `Answer ${index}`,
      orcaAuthored: 'question-answer'
    })
  }
}

it("stops routing a Run check's mail once another consumer takes the Run", async () => {
  const { db, ctx, activeRunId } = harness.setup()
  answersTo(db, 'term_coord')
  const route = db.directMail.routeUnreadDirectMessagesToRunMailbox.bind(db.directMail)
  vi.spyOn(db.directMail, 'routeUnreadDirectMessagesToRunMailbox').mockImplementationOnce(
    (...args) => {
      const page = route(...args)
      db.db
        .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
        .run(activeRunId ?? null)
      return page
    }
  )

  await expect(
    harness.call('orchestration.check', { terminal: 'term_coord' }, ctx)
  ).rejects.toMatchObject({ code: 'consumer_fenced' })
  expect(db.inbox.getUnreadMessages('term_coord')).toHaveLength(
    MAIL - ORCHESTRATION_DELIVERY_BATCH_LIMIT
  )
})

it("stops routing a worker check's mail once its Dispatch is re-attached", async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const task = db.tasks.createTask({ spec: 'work', runId: activeRunId })
  const dispatch = createRootDispatch(db, task.id, 'term_worker')
  answersTo(db, 'term_worker')
  const route = db.directMail.routeUnreadDirectMessagesToDispatchMailbox.bind(db.directMail)
  vi.spyOn(db.directMail, 'routeUnreadDirectMessagesToDispatchMailbox').mockImplementationOnce(
    (...args) => {
      const page = route(...args)
      reattachDispatchConsumer(db, {
        dispatchId: dispatch.id,
        paneKey: 'tab_new:dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        processIncarnation: 'runtime_test:term_new:1'
      })
      return page
    }
  )

  await expect(
    harness.call('orchestration.check', { terminal: 'term_worker' }, ctx)
  ).rejects.toMatchObject({
    code: 'consumer_fenced'
  })
  expect(db.inbox.getUnreadMessages('term_worker')).toHaveLength(
    MAIL - ORCHESTRATION_DELIVERY_BATCH_LIMIT
  )
})
