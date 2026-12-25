import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrchestrationCompatibilityEvidence } from '../../../../../shared/orchestration/orchestration-compatibility-evidence'
import type { RpcContext } from '../../core'
import { isDismissedQuestion } from '../../../../../shared/owner-inbox/owner-inbox-entry'
import { questionAnswerMailId } from '../../../orchestration/db/owner-inbox/owner-inbox-answer-withdrawal'
import { OrchestrationMailboxOwner } from '../../../orchestration/mailbox/routing/mailbox-owner'
import { OWNER_INBOX_METHODS } from './owner-inbox-methods'

const PANE_A = 'tab_a:11111111-1111-4111-8111-111111111111'
const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'

describe('owner inbox methods', () => {
  let db: OrchestrationDb
  // The terminal each pane holds now, which is not the one a question recorded.
  let liveHandles: Record<string, string>
  // The process behind each pane now; a question records the one that asked.
  let liveProcesses: Record<string, string>
  // The agent launch running in each pane's process now; a question records the one that asked.
  let liveLaunches: Record<string, string>
  let notifyMessageArrived: ReturnType<typeof vi.fn>

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    liveHandles = { [PANE_A]: 'term_live_a', [PANE_B]: 'term_live_b' }
    liveProcesses = { [PANE_A]: 'pty_a:inc_1', [PANE_B]: 'pty_b:inc_1' }
    liveLaunches = { [PANE_A]: 'launch_a1', [PANE_B]: 'launch_b1' }
    notifyMessageArrived = vi.fn()
  })
  afterEach(() => db.close())

  function context(caller: 'owner' | 'agent', evidence?: OrchestrationCompatibilityEvidence) {
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      // A pane's launch secret is the terminal's own proof; here the evidence names the pane.
      verifyOrchestrationCompatibilityCaller: (proof?: OrchestrationCompatibilityEvidence) =>
        proof?.paneKey
          ? {
              paneKey: proof.paneKey,
              terminalHandle: proof.terminalHandle ?? 'term_old',
              processIncarnation: liveProcesses[proof.paneKey],
              launchTokenHash: liveLaunches[proof.paneKey]
            }
          : null,
      getTerminalWorktreeIdForPaneKey: () => 'wt_1',
      getAgentStatusRowsForPane: () => [],
      getTerminalHandleForPaneKey: (paneKey: string) => liveHandles[paneKey] ?? null,
      getLiveTerminalPaneKey: (handle: string) =>
        Object.keys(liveHandles).find((paneKey) => liveHandles[paneKey] === handle) ?? null,
      // Orca's own check is tested in asking-agent-confirmation.test.ts; here it answers from the maps above.
      confirmOrchestrationCompatibilityAgent: (
        paneKey: string,
        identity: { processIncarnation: string; launchTokenHash: string | null }
      ) =>
        liveProcesses[paneKey] === identity.processIncarnation &&
        liveLaunches[paneKey] === identity.launchTokenHash
          ? (liveHandles[paneKey] ?? null)
          : null,
      notifyMessageArrived,
      notifyOwnerInboxChanged: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    return {
      caller: caller === 'owner' ? { kind: 'desktop' } : { kind: 'local-cli' },
      orchestrationCompatibilityEvidence: evidence,
      runtime
    } as unknown as RpcContext
  }

  async function call(name: string, params: Record<string, unknown>, ctx: RpcContext) {
    const method = OWNER_INBOX_METHODS.find((entry) => entry.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test names each method's own params.
    return await (method.handler as (params: Record<string, unknown>, ctx: RpcContext) => unknown)(
      params,
      ctx
    )
  }

  const asAgentIn = (paneKey: string) =>
    context('agent', { paneKey, terminalHandle: 'term_old', launchToken: 'secret' })

  const QuestionResult = z.object({
    question: z.object({
      id: z.string(),
      revision: z.number(),
      state: z.string(),
      answerText: z.string().nullable()
    })
  })
  const answer = async (id: string, text: string, ctx: RpcContext, revision = 1) =>
    QuestionResult.parse(await call('inbox.owner.answer', { id, text, revision }, ctx)).question

  async function ask(paneKey: string, title: string) {
    return QuestionResult.parse(await call('questions.add', { title }, asAgentIn(paneKey))).question
  }

  const answerMails = () =>
    db.db
      .prepare(
        "SELECT to_handle, subject, body, payload FROM messages WHERE from_handle = 'orca:questions'"
      )
      .all()

  describe('who may do what', () => {
    it('keeps the owner methods from an agent, and a question from any session but its asker', async () => {
      const question = await ask(PANE_A, 'Merge now?')

      for (const [name, params] of [
        ['inbox.owner.list', {}],
        ['inbox.owner.counts', {}],
        ['inbox.owner.answer', { id: question.id, text: 'yes', revision: 1 }],
        ['inbox.owner.dismiss', { id: question.id, revision: 1 }]
      ] as const) {
        await expect(
          Promise.resolve().then(() => call(name, params, asAgentIn(PANE_A)))
        ).rejects.toThrow('Only your owner answers questions, in Orca.')
      }

      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({
        state: 'open',
        answerText: null
      })
      expect(answerMails()).toEqual([])
    })

    it('keeps a question from a newer agent in the pane, which could never get its answer', async () => {
      const question = await ask(PANE_A, 'Merge now?')
      liveLaunches = { ...liveLaunches, [PANE_A]: 'launch_a2' }
      const newer = asAgentIn(PANE_A)

      for (const [name, params] of [
        ['questions.update', { id: question.id, title: 'Reworded' }],
        ['questions.remove', { id: question.id }]
      ] as const) {
        await expect(Promise.resolve().then(() => call(name, params, newer))).rejects.toMatchObject(
          { code: 'question_not_found' }
        )
      }
      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({
        title: 'Merge now?',
        state: 'open',
        revision: 1
      })
      expect(await call('questions.list', { all: true }, newer)).toEqual({ questions: [] })
    })

    it('refuses a caller that is no verified agent session, and mail posing as the questions sender', async () => {
      await expect(
        Promise.resolve().then(() =>
          call('questions.add', { title: 'Who am I?' }, context('agent'))
        )
      ).rejects.toThrow('Questions come only from an agent')

      expect(() =>
        db.insertMessage({ from: 'orca:questions', to: 'term_live_a', subject: 'Answer: x' })
      ).toThrowError(expect.objectContaining({ code: 'invalid_argument' }))
    })
  })

  describe('delivering the owner answer', () => {
    it('mails the terminal now in the pane once, however often the same answer is sent', async () => {
      const question = await ask(PANE_A, 'Merge now?')
      const owner = context('owner')

      const first = await answer(question.id, 'Wait', owner)
      const again = await answer(question.id, 'Wait', owner)

      expect(first).toMatchObject({ state: 'answered', answerText: 'Wait' })
      expect(again).toEqual(first)
      expect(answerMails()).toEqual([
        {
          to_handle: 'term_live_a',
          subject: 'Answer: Merge now?',
          body: `Wait\n\nOnce you have recorded this answer, run \`orca question remove ${question.id}\`.`,
          payload: JSON.stringify({ questionId: question.id })
        }
      ])
      expect(notifyMessageArrived).toHaveBeenCalledTimes(1)
      expect(notifyMessageArrived).toHaveBeenCalledWith('term_live_a', 'status')
      // Answered, it leaves the owner's feed but stays on the asker's until it removes it.
      expect(await call('inbox.owner.list', {}, owner)).toEqual({ feed: [] })
      expect(await call('questions.list', {}, asAgentIn(PANE_A))).toMatchObject({
        questions: [{ id: question.id, state: 'answered' }]
      })
      await expect(
        Promise.resolve().then(() =>
          call('inbox.owner.answer', { id: question.id, text: 'Now', revision: 1 }, owner)
        )
      ).rejects.toMatchObject({ code: 'answer_conflict' })
      await expect(
        Promise.resolve().then(() =>
          call('inbox.owner.dismiss', { id: question.id, revision: 1 }, owner)
        )
      ).rejects.toMatchObject({ code: 'question_not_open' })
      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({ state: 'answered' })
      expect(answerMails()).toHaveLength(1)
    })

    it('lands an answer to a Run coordinator in the mailbox its check reads, and takes it back from there', async () => {
      const run = db.createRun({
        objective: 'Ship it',
        coordinatorHandle: 'term_live_a',
        coordinatorPaneKey: PANE_A
      })
      const question = await ask(PANE_A, 'Merge now?')

      await answer(question.id, 'Wait', context('owner'))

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
      expect(db.getUnreadMessages(reads!).map((mail) => mail.id)).toEqual([
        questionAnswerMailId(question.id)
      ])
      expect(notifyMessageArrived).toHaveBeenCalledWith(`run:${run.id}`, 'status')

      db.withdrawUnreadQuestionAnswers({ launchTokenHash: 'launch_a1' })
      expect(db.getUnreadMessages(reads!)).toEqual([])
    })

    it('refuses an answer to a question its agent reworded, then takes the one that names the new wording once', async () => {
      const question = await ask(PANE_A, 'Merge now?')
      const owner = context('owner')
      await call(
        'questions.update',
        { id: question.id, title: 'Merge after lunch?' },
        asAgentIn(PANE_A)
      )

      for (const [name, params] of [
        ['inbox.owner.answer', { id: question.id, text: 'Now', revision: 1 }],
        ['inbox.owner.dismiss', { id: question.id, revision: 1 }]
      ] as const) {
        await expect(Promise.resolve().then(() => call(name, params, owner))).rejects.toMatchObject(
          { code: 'question_changed' }
        )
      }
      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({
        state: 'open',
        revision: 2,
        title: 'Merge after lunch?'
      })
      expect(answerMails()).toEqual([])

      const first = await answer(question.id, 'After lunch', owner, 2)
      const again = await answer(question.id, 'After lunch', owner, 2)
      expect(again).toEqual(first)
      expect(answerMails()).toHaveLength(1)
      // The answered wording is not the one an older read names.
      await expect(
        Promise.resolve().then(() => answer(question.id, 'After lunch', owner, 1))
      ).rejects.toMatchObject({ code: 'answer_conflict' })
    })

    it('takes back an answer its asking launch ended without reading, even of a removed question, and keeps one it read', async () => {
      const unread = await ask(PANE_A, 'Merge now?')
      const read = await ask(PANE_A, 'Delete branch?')
      const removed = await ask(PANE_A, 'Rebase?')
      const owner = context('owner')
      await answer(unread.id, 'Wait', owner)
      await answer(read.id, 'Yes', owner)
      await answer(removed.id, 'No', owner)
      // The agent removes a question without having read its mail.
      await call('questions.remove', { id: removed.id }, asAgentIn(PANE_A))
      db.markAsRead([questionAnswerMailId(read.id)], { kind: 'terminal', handle: 'term_live_a' })

      // The launch that asked ends: another agent now runs in the same pane and handle.
      expect(db.withdrawUnreadQuestionAnswers({ launchTokenHash: 'launch_a1' })).toEqual(['wt_1'])
      liveLaunches = { ...liveLaunches, [PANE_A]: 'launch_a2' }

      // Read answer mail goes too: the next agent's `check --all` selects by handle.
      expect(db.getAllMessagesForHandle('term_live_a')).toEqual([])
      expect(db.getOwnerInboxEntry(unread.id)).toMatchObject({ state: 'open', answerText: null })
      expect(db.getOwnerInboxEntry(read.id)).toMatchObject({ state: 'answered', answerText: 'Yes' })
      expect(db.getOwnerInboxEntry(removed.id)).toMatchObject({ state: 'removed' })
      await expect(
        Promise.resolve().then(() => answer(unread.id, 'Wait', owner))
      ).rejects.toMatchObject({ code: 'asker_unavailable' })
      expect(answerMails()).toEqual([])
    })

    it('takes back an unread answer by the terminal process when Orca no longer holds the launch token', async () => {
      const question = await ask(PANE_B, 'Merge now?')
      await answer(question.id, 'Wait', context('owner'))

      expect(db.withdrawUnreadQuestionAnswers({ processIncarnation: 'pty_b:inc_1' })).toEqual([
        'wt_1'
      ])

      expect(db.getUnreadMessages('term_live_b')).toEqual([])
      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({ state: 'open', answerText: null })
    })

    it('never moves an unread answer to the coordinator when the asking Dispatch settles', async () => {
      const run = db.createRun({
        objective: 'Ship it',
        coordinatorHandle: 'term_boss',
        coordinatorPaneKey: null
      })
      const task = db.createTask({ spec: 'work', runId: run.id })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_live_a',
        assigneePaneKey: PANE_A,
        creator: { kind: 'system' },
        maxDepth: 3
      })
      const question = await ask(PANE_A, 'Merge now?')
      await answer(question.id, 'Wait', context('owner'))
      const mailbox = `dispatch:${dispatch.id}`
      expect(db.getUnreadMessages(mailbox)).toHaveLength(1)
      // A federated Dispatch reaches the move with no settlement here.
      expect(db.routeUnreadDispatchMailboxToRunMailbox(dispatch.id, run.id).routedCount).toBe(0)

      db.completeDispatch(dispatch.id)
      db.routeUnreadDispatchMailboxToRunMailbox(dispatch.id, run.id)

      expect(db.getAllMessagesForHandle(`run:${run.id}`)).toEqual([])
      // What the asker's own check reads once it works no Dispatch.
      const own = db.getUnreadMessages('term_live_a', undefined, { excludeRunOwnedDirect: true })
      expect(own.map((mail) => mail.id)).toEqual([questionAnswerMailId(question.id)])
    })

    it('takes back a coordinator asker answers when another coordinator takes its Run', async () => {
      const run = db.createRun({
        objective: 'Ship it',
        coordinatorHandle: 'term_live_a',
        coordinatorPaneKey: PANE_A
      })
      const unread = await ask(PANE_A, 'Merge now?')
      const read = await ask(PANE_A, 'Delete branch?')
      await answer(unread.id, 'Wait', context('owner'))
      await answer(read.id, 'Yes', context('owner'))
      db.markAsRead([questionAnswerMailId(read.id)], { kind: 'terminal', handle: 'term_live_a' })
      // The same coordinator binding again keeps its answers.
      db.bindRun({ runId: run.id, coordinatorHandle: 'term_new_a', coordinatorPaneKey: PANE_A })
      expect(db.getAllMessagesForHandle(`run:${run.id}`)).toHaveLength(2)

      db.bindRun({ runId: run.id, coordinatorHandle: 'term_live_b', coordinatorPaneKey: PANE_B })

      expect(db.getAllMessagesForHandle(`run:${run.id}`)).toEqual([])
      expect(db.getOwnerInboxEntry(unread.id)).toMatchObject({ state: 'open', answerText: null })
      expect(db.getOwnerInboxEntry(read.id)).toMatchObject({ state: 'answered' })
    })

    it('reopens a coordinator asker question when it moves to another Run without reading the answer', async () => {
      const seat = { coordinatorHandle: 'term_live_a', coordinatorPaneKey: PANE_A }
      const run = db.createRun({ objective: 'Ship it', ...seat })
      const question = await ask(PANE_A, 'Merge now?')
      await answer(question.id, 'Wait', context('owner'))
      expect(db.getUnreadMessages(`run:${run.id}`)).toHaveLength(1)

      const next = db.createRun({
        objective: 'Next',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      db.bindRun({ runId: next.id, ...seat })

      expect(db.getAllMessagesForHandle(`run:${run.id}`)).toEqual([])
      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({ state: 'open', answerText: null })
    })

    it('archives a question without answering it, once, with no mail', async () => {
      const question = await ask(PANE_A, 'Merge now?')
      const owner = context('owner')

      await call('inbox.owner.dismiss', { id: question.id, revision: 1 }, owner)
      await call('inbox.owner.dismiss', { id: question.id, revision: 1 }, owner)

      const dismissed = db.getOwnerInboxEntry(question.id)!
      expect(dismissed).toMatchObject({
        state: 'removed',
        closedBy: 'owner',
        closedAt: expect.any(Number)
      })
      expect(isDismissedQuestion(dismissed)).toBe(true)
      expect(answerMails()).toEqual([])
      expect(notifyMessageArrived).not.toHaveBeenCalled()
    })

    it('leaves the question open when its answer mail cannot be stored', async () => {
      const question = await ask(PANE_A, 'Merge now?')
      db.insertMessage({
        id: questionAnswerMailId(question.id),
        from: 'term_x',
        to: 'term_y',
        subject: 'taken'
      })

      await expect(
        Promise.resolve().then(() =>
          call(
            'inbox.owner.answer',
            { id: question.id, text: 'yes', revision: 1 },
            context('owner')
          )
        )
      ).rejects.toThrow()

      expect(db.getOwnerInboxEntry(question.id)).toMatchObject({
        state: 'open',
        answerText: null
      })
      expect(notifyMessageArrived).not.toHaveBeenCalled()
    })
  })
})
