import { describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { CODEX_USER_INPUT_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { codexQuestionItems, codexRepliedItemIds } from './codex-structured-prompt-items'
import {
  answerCodexPrompt,
  applyCodexPromptAnswer,
  prepareCodexPromptAnswer
} from './codex-structured-prompt-replies'

function pick(options: { label: string; description?: string }[], index: number, other?: string) {
  const params = {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'item-1',
    questions: [{ id: 'database', question: 'Which database?', isOther: false, options }]
  }
  const [item] = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
  const [question] = agentSessionPromptQuestions(item!.body)
  const prompt = new CodexPromptRegistry().register({
    id: 7,
    method: CODEX_USER_INPUT_METHOD,
    params
  })
  const answers = [
    {
      questionId: question!.id,
      optionIds: [question!.options[index]!.id],
      ...(other ? { other } : {})
    }
  ]
  return applyCodexPromptAnswer(
    prompt!,
    prepareCodexPromptAnswer(prompt!, { kind: 'answers', answers })
  )
}

describe('a picked Codex question option', () => {
  it('sends its note after the pick', () => {
    expect(
      pick([{ label: 'SQLite', description: 'Embedded.' }, { label: 'Postgres' }], 0, 'for tests')
    ).toEqual({ answers: { database: { answers: ['SQLite — Embedded, for tests'] } } })
  })

  it('sends its description with its label', () => {
    const options = [
      { label: 'SQLite', description: 'Embedded' },
      { label: 'Postgres', description: '  Runs as a server  ' }
    ]
    expect(pick(options, 1)).toEqual({
      answers: { database: { answers: ['Postgres — Runs as a server'] } }
    })
  })

  it('sends the label alone when the option has no description', () => {
    expect(pick([{ label: 'SQLite' }, { label: 'Postgres', description: ' ' }], 1)).toEqual({
      answers: { database: { answers: ['Postgres'] } }
    })
  })

  it('sends the label alone when same-label options make the pick ambiguous', () => {
    const options = [
      { label: 'Postgres', description: 'Managed' },
      { label: 'Postgres', description: 'Self-hosted' }
    ]
    expect(pick(options, 0)).toEqual({ answers: { database: { answers: ['Postgres'] } } })
  })
})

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

  it('reports a reply the app-server could not take instead of dropping it', () => {
    const { answer } = answering(false)
    answer(0).sent()
    expect(() => answer(1).sent()).toThrow('could not take the answer')
  })
})
