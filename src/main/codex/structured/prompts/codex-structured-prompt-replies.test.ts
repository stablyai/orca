import { describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { CODEX_USER_INPUT_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { codexQuestionItems, codexRepliedItemIds } from './codex-structured-prompt-items'
import { answerCodexPrompt, prepareCodexPromptAnswer } from './codex-structured-prompt-replies'

describe('answering a Codex request of two questions', () => {
  const params = {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'item-1',
    questions: [
      { id: 'target', question: 'Target?', isOther: true, options: [] },
      { id: 'notes', question: 'Notes?', isOther: true, options: [] }
    ]
  }
  const items = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
  const itemIds = items.map(({ identity }) => agentJournalItemKey(identity))

  function answering(written: boolean) {
    const registry = new CodexPromptRegistry()
    registry.register({ id: 7, method: CODEX_USER_INPUT_METHOD, params })
    for (const itemId of itemIds) {
      registry.bindJournalItemId(itemId, 'thread-1', 'item-1', 'turn-1')
    }
    const connection = { respond: vi.fn(() => written) }
    const answer = (index: number) => {
      const claim = registry.claim(itemIds[index]!, 'question')!
      const response = {
        kind: 'answers' as const,
        answers: [{ questionId: items[index]!.questionId, optionIds: [], other: 'x' }]
      }
      const prepared = prepareCodexPromptAnswer(claim.prompt, response)
      return { claim, sent: () => answerCodexPrompt(registry, connection, claim, prepared) }
    }
    return { connection, answer }
  }

  it('holds the first answer, then sends one reply that carries every question', () => {
    const { connection, answer } = answering(true)
    expect(answer(0).sent()).toBe(false)
    expect(connection.respond).not.toHaveBeenCalled()
    const last = answer(1)
    expect(last.sent()).toBe(true)
    expect(connection.respond).toHaveBeenCalledOnce()
    expect(codexRepliedItemIds(last.claim.prompt, last.claim.itemId)).toEqual(itemIds)
  })
})

it('sends the note after the picked option', () => {
  const params = {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'item-1',
    questions: [
      {
        id: 'database',
        question: 'Which database?',
        isOther: false,
        options: [{ label: 'SQLite', description: 'Embedded.' }, { label: 'Postgres' }]
      }
    ]
  }
  const [item] = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
  const itemId = agentJournalItemKey(item!.identity)
  const registry = new CodexPromptRegistry()
  registry.register({ id: 7, method: CODEX_USER_INPUT_METHOD, params })
  registry.bindJournalItemId(itemId, 'thread-1', 'item-1', 'turn-1')
  const claim = registry.claim(itemId, 'question')!
  const connection = { respond: vi.fn(() => true) }
  const prepared = prepareCodexPromptAnswer(claim.prompt, {
    kind: 'answers',
    answers: [
      {
        questionId: item!.questionId,
        optionIds: [agentSessionPromptQuestions(item!.body)[0]!.options[0]!.id],
        other: 'for tests'
      }
    ]
  })

  expect(answerCodexPrompt(registry, connection, claim, prepared)).toBe(true)
  expect(connection.respond).toHaveBeenCalledWith(7, {
    answers: { database: { answers: ['SQLite — Embedded, for tests'] } }
  })
})
