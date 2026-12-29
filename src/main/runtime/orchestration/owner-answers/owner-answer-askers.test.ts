import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createOwnerQuestionHarness,
  PANE_A
} from '../../rpc/methods/owner-messages/owner-question-harness.test-fixture'
import { askerStillRuns, sweepEndedAskers, type AskerReaders } from './owner-answer-askers'

// An asker can end while Orca is down, so no exit takes its answer back. The next terminal listing must:
// an answer its launch never read is for that launch alone.
describe('the answer of an asker that ended unseen', () => {
  let h: ReturnType<typeof createOwnerQuestionHarness>
  let readers: AskerReaders
  beforeEach(() => {
    h = createOwnerQuestionHarness()
    const { runtime } = h.context('owner')
    readers = {
      confirmAgent: (...args) =>
        runtime.parts.orchestration.orchestrationCallerVerifier.confirmAgent(...args),
      handleForPane: (paneKey) => runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
    }
    h.db.askerStillRuns = (asker) => askerStillRuns(readers, asker)
  })
  afterEach(() => h.db.close())

  const answered = async () => {
    const question = await h.ask(PANE_A, 'Merge now?')
    await h.answer(question.id, 'Wait', h.context('owner'))
    return question
  }
  const listed = (livePtyIds: string[], hostListed = true) => ({
    hostListed: () => hostListed,
    livePtyIds: new Set(livePtyIds)
  })

  it('reopens when the asking launch is gone from a listed host, and only then', async () => {
    const question = await answered()

    expect(sweepEndedAskers(h.db, readers, listed(['pty_a', 'pty_b']))).toBe(0)
    h.liveLaunches[PANE_A] = 'launch_a2'
    expect(sweepEndedAskers(h.db, readers, listed(['pty_a'], false))).toBe(0)
    expect(h.stored(question.id)).toMatchObject({ state: 'answered' })

    expect(sweepEndedAskers(h.db, readers, listed(['pty_a']))).toBe(1)
    expect(h.stored(question.id)).toMatchObject({ state: 'open', answerText: null })
    expect(h.answerMails()).toEqual([])
  })

  it('reopens when the asking terminal process is gone', async () => {
    const question = await answered()

    expect(sweepEndedAskers(h.db, readers, listed(['pty_b']))).toBe(1)
    expect(h.stored(question.id)).toMatchObject({ state: 'open' })
  })

  it('takes a Run answer back from a later agent in the same pane that binds the Run again', async () => {
    const seat = { coordinatorHandle: 'term_live_a', coordinatorPaneKey: PANE_A }
    const run = h.db.runs.createRun({ objective: 'Ship it', ...seat })
    const question = await answered()
    h.db.runBindings.bindRun({ runId: run.id, ...seat })
    expect(h.db.inbox.getUnreadMessages(`run:${run.id}`)).toHaveLength(1)

    // After a restart the pane's terminal has a new handle, and the agent now in it binds the Run.
    h.liveLaunches[PANE_A] = 'launch_a2'
    h.db.runBindings.bindRun({
      runId: run.id,
      coordinatorHandle: 'term_new_a',
      coordinatorPaneKey: PANE_A
    })

    expect(h.db.inbox.getUnreadMessages(`run:${run.id}`)).toEqual([])
    expect(h.stored(question.id)).toMatchObject({ state: 'open' })
  })
})
