import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { questionAnswerNotice } from '../../../orchestration/db/owner-messages/owner-answer-reveal'
import { createOwnerQuestionHarness, PANE_A, PANE_B } from './owner-question-harness.test-fixture'

describe('answering an agent question from Activity', () => {
  let h: ReturnType<typeof createOwnerQuestionHarness>
  let db: ReturnType<typeof createOwnerQuestionHarness>['db']
  beforeEach(() => {
    h = createOwnerQuestionHarness()
    db = h.db
  })
  afterEach(() => db.close())
  const refused = (...args: Parameters<typeof h.attempt>) => expect(h.attempt(...args)).rejects

  describe('who may do what', () => {
    it('keeps the owner methods from an agent, and a question from any agent but its asker', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')

      for (const [name, params] of [
        ['ownerMessages.owner.list', {}],
        ['ownerMessages.owner.answer', { id: question.id, text: 'yes', revision: 1 }],
        ['ownerMessages.owner.clear', { messages: [{ id: question.id, revision: 1 }] }]
      ] as const) {
        await refused(name, params, h.asAgentIn(PANE_A)).toThrow(/^Only your owner/)
      }
      expect(h.stored(question.id)).toMatchObject({ state: 'open', answerText: null })
      expect(h.answerMails()).toEqual([])

      for (const [name, params] of [
        ['ownerMessages.update', { kind: 'question', id: question.id, title: 'Reworded' }],
        ['ownerMessages.remove', { kind: 'question', id: question.id }]
      ] as const) {
        await refused(name, params, h.asAgentIn(PANE_B)).toMatchObject({
          code: 'owner_message_not_found'
        })
      }
      expect(
        await h.call('ownerMessages.list', { kind: 'question', all: true }, h.asAgentIn(PANE_B))
      ).toEqual({ messages: [] })
    })

    it('keeps a question from a newer agent in the pane, which could never get its answer', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')
      h.liveLaunches[PANE_A] = 'launch_a2'
      const newer = h.asAgentIn(PANE_A)

      for (const [name, params] of [
        ['ownerMessages.update', { kind: 'question', id: question.id, title: 'Reworded' }],
        ['ownerMessages.remove', { kind: 'question', id: question.id }]
      ] as const) {
        await refused(name, params, newer).toMatchObject({ code: 'owner_message_not_found' })
      }
      expect(h.stored(question.id)).toMatchObject({
        title: 'Merge now?',
        state: 'open',
        revision: 1
      })
      expect(await h.call('ownerMessages.list', { kind: 'question', all: true }, newer)).toEqual({
        messages: []
      })
    })

    it('refuses a caller that is no verified agent, and mail posing as the questions sender', async () => {
      await refused(
        'ownerMessages.add',
        { kind: 'question', title: 'Who?' },
        h.context('agent')
      ).toThrow('Only an agent running in an Orca terminal')

      expect(() =>
        db.messages.insertMessage({ from: 'orca:questions', to: 'term_live_a', subject: 'x' })
      ).toThrowError(expect.objectContaining({ code: 'invalid_argument' }))
    })
  })

  describe('delivering the owner answer', () => {
    it('mails the terminal now in the pane once, however often the same answer is sent', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')
      const owner = h.context('owner')

      const first = await h.answer(question.id, 'Wait', owner)
      const again = await h.answer(question.id, 'Wait', owner)

      expect(first).toMatchObject({ state: 'answered', answerText: 'Wait' })
      expect(again).toEqual(first)
      expect(h.answerMails()).toEqual([
        {
          to_handle: 'term_live_a',
          subject: 'Answer: Merge now?',
          // Never the answer: anyone reading this mailbox sees the mail.
          body: questionAnswerNotice(question.id),
          payload: JSON.stringify({ questionId: question.id })
        }
      ])
      expect(h.notifyMessageArrived).toHaveBeenCalledTimes(1)
      expect(h.notifyMessageArrived).toHaveBeenCalledWith('term_live_a', 'status')
      // Answered, it leaves the owner's feed but stays on the asker's until it removes it.
      expect(await h.call('ownerMessages.owner.list', {}, owner)).toEqual({
        omitted: 0,
        messages: []
      })
      expect(
        await h.call('ownerMessages.list', { kind: 'question' }, h.asAgentIn(PANE_A))
      ).toMatchObject({ messages: [{ id: question.id, state: 'answered' }] })
      await refused(
        'ownerMessages.owner.answer',
        { id: question.id, text: 'Now', revision: 1 },
        owner
      ).toMatchObject({ code: 'answer_conflict' })
      const clear = { messages: [{ id: question.id, revision: 1 }] }
      await refused('ownerMessages.owner.clear', clear, owner).toMatchObject({
        code: 'owner_message_not_found'
      })
      expect(h.stored(question.id)).toMatchObject({ state: 'answered' })
      expect(h.answerMails()).toHaveLength(1)
    })

    it('refuses an answer to a question its agent reworded, then takes the one that names the new wording once', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')
      const owner = h.context('owner')
      await h.call(
        'ownerMessages.update',
        { kind: 'question', id: question.id, title: 'Merge after lunch?' },
        h.asAgentIn(PANE_A)
      )

      await refused(
        'ownerMessages.owner.answer',
        { id: question.id, text: 'Now', revision: 1 },
        owner
      ).toMatchObject({ code: 'question_changed' })
      await refused(
        'ownerMessages.owner.clear',
        { messages: [{ id: question.id, revision: 1 }] },
        owner
      ).toMatchObject({ code: 'owner_message_not_found' })
      expect(h.stored(question.id)).toMatchObject({
        state: 'open',
        revision: 2,
        title: 'Merge after lunch?'
      })
      expect(h.answerMails()).toEqual([])

      const first = await h.answer(question.id, 'After lunch', owner, 2)
      expect(await h.answer(question.id, 'After lunch', owner, 2)).toEqual(first)
      expect(h.answerMails()).toHaveLength(1)
      // The answered wording is not the one an older read names.
      await refused(
        'ownerMessages.owner.answer',
        { id: question.id, text: 'After lunch', revision: 1 },
        owner
      ).toMatchObject({ code: 'answer_conflict' })
    })

    it('sets a question aside without answering it, once, with no mail', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')
      const owner = h.context('owner')

      const clear = { messages: [{ id: question.id, revision: 1 }] }
      await h.call('ownerMessages.owner.clear', clear, owner)
      await refused('ownerMessages.owner.clear', clear, owner).toMatchObject({
        code: 'owner_message_not_found'
      })

      expect(h.stored(question.id)).toMatchObject({
        state: 'removed',
        closedBy: 'owner',
        closedAt: expect.any(Number)
      })
      expect(h.answerMails()).toEqual([])
      expect(h.notifyMessageArrived).not.toHaveBeenCalled()
    })

    it('leaves the question open when its answer mail cannot be stored', async () => {
      const question = await h.ask(PANE_A, 'Merge now?')
      vi.spyOn(db.messages, 'insertMessage').mockImplementationOnce(() => {
        throw new Error('disk full')
      })

      await refused(
        'ownerMessages.owner.answer',
        { id: question.id, text: 'yes', revision: 1 },
        h.context('owner')
      ).toThrow()

      expect(h.stored(question.id)).toMatchObject({ state: 'open', answerText: null })
      expect(h.notifyMessageArrived).not.toHaveBeenCalled()
    })
  })
})
