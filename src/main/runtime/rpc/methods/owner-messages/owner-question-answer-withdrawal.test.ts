import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationMailboxOwner } from '../../../orchestration/mailbox/routing/mailbox-owner'
import { createOwnerQuestionHarness, PANE_A, PANE_B } from './owner-question-harness.test-fixture'

// An answer is read only by the launch that asked: it never moves to another reader, and an unread one
// reopens its question.
describe('an owner answer its asking agent never read', () => {
  let h: ReturnType<typeof createOwnerQuestionHarness>
  let db: ReturnType<typeof createOwnerQuestionHarness>['db']
  beforeEach(() => {
    h = createOwnerQuestionHarness()
    db = h.db
  })
  afterEach(() => db.close())
  const refused = (...args: Parameters<typeof h.attempt>) => expect(h.attempt(...args)).rejects

  it('lands an answer to a Run coordinator in the mailbox its check reads, and takes it back from there', async () => {
    const run = db.runs.createRun({
      objective: 'Ship it',
      coordinatorHandle: 'term_live_a',
      coordinatorPaneKey: PANE_A
    })
    const question = await h.ask(PANE_A, 'Merge now?')

    await h.answer(question.id, 'Wait', h.context('owner'))

    const reads = new OrchestrationMailboxOwner({
      getDb: () => db,
      getTerminal: () => null,
      getTerminalProcessIncarnation: () => null,
      onRoutedMessageTypes: vi.fn(),
      onForeignMailboxRouted: vi.fn()
    }).resolve({
      ptyId: 'pty_a',
      handle: 'term_live_a',
      paneKeys: [PANE_A],
      lastAgentStatus: null,
      lastAgentStatusObservedLive: false
    })
    expect(reads).toBe(`run:${run.id}`)
    expect(db.inbox.getUnreadMessages(reads!).map((mail) => mail.id)).toEqual([
      h.mailIdOf(question.id)
    ])
    expect(h.notifyMessageArrived).toHaveBeenCalledWith(`run:${run.id}`, 'status')

    db.ownerQuestionAnswers.withdrawLaunch({ launchTokenHash: 'launch_a1' })
    expect(db.inbox.getUnreadMessages(reads!)).toEqual([])
  })

  it('takes back an answer its asking launch ended without reading, even of a removed question, and keeps one it read', async () => {
    const unread = await h.ask(PANE_A, 'Merge now?')
    const read = await h.ask(PANE_A, 'Delete branch?')
    const removed = await h.ask(PANE_A, 'Rebase?')
    const owner = h.context('owner')
    await h.answer(unread.id, 'Wait', owner)
    await h.answer(read.id, 'Yes', owner)
    await h.answer(removed.id, 'No', owner)
    // The agent removes a question without having read its mail.
    await h.call('ownerMessages.remove', { kind: 'question', id: removed.id }, h.asAgentIn(PANE_A))
    db.ownerQuestionAnswers.noteRead([read.id])

    // The launch that asked ends: another agent now runs in the same pane and handle.
    expect(db.ownerQuestionAnswers.withdrawLaunch({ launchTokenHash: 'launch_a1' })).toBe(1)
    h.liveLaunches[PANE_A] = 'launch_a2'

    // Read answer mail goes too: the next agent's `check --all` selects by handle.
    expect(
      db.inbox.getAllMessagesForHandle('term_live_a').every((mail) => /taken back/.test(mail.body))
    ).toBe(true)
    expect([unread, read, removed].map((q) => h.mailIdOf(q.id))).toEqual([null, null, null])
    expect(h.stored(unread.id)).toMatchObject({ state: 'open', answerText: null })
    expect(h.stored(read.id)).toMatchObject({ state: 'answered', answerText: 'Yes' })
    expect(h.stored(removed.id)).toMatchObject({ state: 'removed' })
    await refused(
      'ownerMessages.owner.answer',
      { id: unread.id, text: 'Wait', revision: 1 },
      owner
    ).toMatchObject({ code: 'asker_unavailable' })
    expect(h.answerMails()).toEqual([])
  })

  it('reopens a question whose answer mail someone else took, but not one its asker was shown', async () => {
    const taken = await h.ask(PANE_A, 'Merge now?')
    const listed = await h.ask(PANE_B, 'Delete branch?')
    const owner = h.context('owner')
    await h.answer(taken.id, 'Wait', owner)
    await h.answer(listed.id, 'Yes', owner)
    // A plain shell's check in the pane takes the mail and sees only its notice.
    db.inbox.markAsRead([h.mailIdOf(taken.id)!], { kind: 'terminal', handle: 'term_live_a' })
    await h.call('ownerMessages.list', { kind: 'question', all: true }, h.asAgentIn(PANE_B))

    const closedAt = db.ownerMessages.get(taken.id)!.closedAt!
    expect(db.ownerMessages.deleteArchived({ messages: [{ id: taken.id, closedAt }] })).toEqual({
      deleted: 0,
      kept: [taken.id]
    })
    db.ownerQuestionAnswers.withdrawLaunch({ launchTokenHash: 'launch_a1' })
    db.ownerQuestionAnswers.withdrawLaunch({ launchTokenHash: 'launch_b1' })

    expect(h.stored(taken.id)).toMatchObject({ state: 'open', answerText: null })
    expect(h.stored(listed.id)).toMatchObject({ state: 'answered', answerText: 'Yes' })
  })

  it('takes back an unread answer by the terminal process when Orca no longer holds the launch token', async () => {
    const question = await h.ask(PANE_B, 'Merge now?')
    await h.answer(question.id, 'Wait', h.context('owner'))

    expect(db.ownerQuestionAnswers.withdrawLaunch({ processIncarnation: 'pty_b:inc_1' })).toBe(1)

    expect(db.inbox.getUnreadMessages('term_live_b')).toEqual([])
    expect(h.stored(question.id)).toMatchObject({ state: 'open', answerText: null })
  })

  it('never moves an unread answer to the coordinator when the asking Dispatch settles', async () => {
    const run = db.runs.createRun({
      objective: 'Ship it',
      coordinatorHandle: 'term_boss',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ spec: 'work', runId: run.id })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_live_a',
      assigneePaneKey: PANE_A,
      creator: { kind: 'system' },
      maxDepth: 3
    })
    const question = await h.ask(PANE_A, 'Merge now?')
    await h.answer(question.id, 'Wait', h.context('owner'))
    const mailbox = `dispatch:${dispatch.id}`
    expect(db.inbox.getUnreadMessages(mailbox)).toHaveLength(1)
    // A federated Dispatch reaches the move with no settlement here.
    expect(
      db.directMail.routeUnreadDispatchMailboxToRunMailbox(dispatch.id, run.id).routedCount
    ).toBe(0)

    db.dispatchCompletion.completeDispatch(dispatch.id)
    db.directMail.routeUnreadDispatchMailboxToRunMailbox(dispatch.id, run.id)

    expect(db.inbox.getAllMessagesForHandle(`run:${run.id}`)).toEqual([])
    // What the asker's own check reads once it works no Dispatch.
    const own = db.inbox.getUnreadMessages('term_live_a', undefined, {
      excludeRunOwnedDirect: true
    })
    expect(own.map((mail) => mail.id)).toEqual([h.mailIdOf(question.id)])

    // Nor into the Run's mailbox, and still in its own check, once its address had also coordinated that Run.
    db.db
      .prepare('INSERT INTO run_coordinator_handles (run_id, terminal_handle) VALUES (?, ?)')
      .run(run.id, 'term_live_a')
    expect(
      db.foreignDirectMail.routeForeignDirectMessagesToOwnedMailboxes('term_live_a')
    ).toMatchObject({ routedCount: 0 })
    expect(
      db.inbox.getUnreadMessages('term_live_a', undefined, { excludeRunOwnedDirect: true })
    ).toHaveLength(1)
  })

  it.each(['a Dispatch in', 'the coordinator seat of', 'both the seat and a Dispatch of'])(
    'brings an unread answer to its asker that now holds %s another Run',
    async (next) => {
      const seat = { coordinatorHandle: 'term_boss', coordinatorPaneKey: null }
      const dispatchIn = (runId: string) =>
        db.dispatches.createDispatchContext({
          taskId: db.tasks.createTask({ spec: 'work', runId }).id,
          assigneeHandle: 'term_live_a',
          assigneePaneKey: PANE_A,
          creator: { kind: 'system' },
          maxDepth: 3
        })
      const first = dispatchIn(db.runs.createRun({ objective: 'Ship it', ...seat }).id)
      const question = await h.ask(PANE_A, 'Merge now?')
      await h.answer(question.id, 'Wait', h.context('owner'))
      db.dispatchCompletion.completeDispatch(first.id)

      const mine = { coordinatorHandle: 'term_live_a', coordinatorPaneKey: PANE_A }
      const other = db.runs.createRun({
        objective: 'Next',
        ...(next === 'a Dispatch in' ? seat : mine)
      })
      const second = next === 'the coordinator seat of' ? null : dispatchIn(other.id)
      const mailbox = next === 'a Dispatch in' ? `dispatch:${second!.id}` : `run:${other.id}`
      const reads = new OrchestrationMailboxOwner({
        getDb: () => db,
        getTerminal: () => null,
        getTerminalProcessIncarnation: () => null,
        onRoutedMessageTypes: vi.fn(),
        onForeignMailboxRouted: vi.fn()
      }).resolve(
        {
          ptyId: 'pty_a',
          handle: 'term_live_a',
          paneKeys: [PANE_A],
          lastAgentStatus: null,
          lastAgentStatusObservedLive: false
        },
        'term_live_a',
        { requireRequestedMail: true }
      )

      expect(reads).toBe(mailbox)
      expect(db.inbox.getUnreadMessages(mailbox).map((mail) => mail.id)).toEqual([
        h.mailIdOf(question.id)
      ])
    }
  )

  it('takes back a coordinator asker answers when another coordinator takes its Run', async () => {
    const run = db.runs.createRun({
      objective: 'Ship it',
      coordinatorHandle: 'term_live_a',
      coordinatorPaneKey: PANE_A
    })
    const unread = await h.ask(PANE_A, 'Merge now?')
    const read = await h.ask(PANE_A, 'Delete branch?')
    await h.answer(unread.id, 'Wait', h.context('owner'))
    await h.answer(read.id, 'Yes', h.context('owner'))
    db.ownerQuestionAnswers.noteRead([read.id])
    // The same coordinator binding again keeps its answers.
    db.runBindings.bindRun({
      runId: run.id,
      coordinatorHandle: 'term_new_a',
      coordinatorPaneKey: PANE_A
    })
    expect(db.inbox.getAllMessagesForHandle(`run:${run.id}`)).toHaveLength(2)

    db.runBindings.bindRun({
      runId: run.id,
      coordinatorHandle: 'term_live_b',
      coordinatorPaneKey: PANE_B
    })

    expect(db.inbox.getUnreadMessages(`run:${run.id}`)).toEqual([])
    expect(h.mailIdOf(read.id)).toBeNull()
    expect(h.stored(unread.id)).toMatchObject({ state: 'open', answerText: null })
    expect(h.stored(read.id)).toMatchObject({ state: 'answered' })
  })

  it('reopens a coordinator asker question when it moves to another Run without reading the answer', async () => {
    const seat = { coordinatorHandle: 'term_live_a', coordinatorPaneKey: PANE_A }
    const run = db.runs.createRun({ objective: 'Ship it', ...seat })
    const question = await h.ask(PANE_A, 'Merge now?')
    await h.answer(question.id, 'Wait', h.context('owner'))
    expect(db.inbox.getUnreadMessages(`run:${run.id}`)).toHaveLength(1)

    const next = db.runs.createRun({
      objective: 'Next',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    db.runBindings.bindRun({ runId: next.id, ...seat })

    expect(db.inbox.getUnreadMessages(`run:${run.id}`)).toEqual([])
    expect(h.stored(question.id)).toMatchObject({ state: 'open', answerText: null })
  })

  it('reopens an unread answer when orchestration is reset, and keeps a read one', async () => {
    const unread = await h.ask(PANE_A, 'Merge now?')
    const read = await h.ask(PANE_A, 'Delete branch?')
    await h.answer(unread.id, 'Wait', h.context('owner'))
    await h.answer(read.id, 'Yes', h.context('owner'))
    db.ownerQuestionAnswers.noteRead([read.id])

    db.resets.resetMessages()

    expect(h.stored(unread.id)).toMatchObject({ state: 'open', answerText: null })
    expect(h.stored(read.id)).toMatchObject({ state: 'answered', answerText: 'Yes' })
    expect(h.mailIdOf(read.id)).toBeNull()
  })
})
