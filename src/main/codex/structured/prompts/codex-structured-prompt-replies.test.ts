import { describe, expect, it } from 'vitest'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { CODEX_USER_INPUT_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { codexQuestionItems } from './codex-structured-prompt-items'
import { applyCodexPromptAnswer, prepareCodexPromptAnswer } from './codex-structured-prompt-replies'

function pick(options: { label: string; description?: string }[], index: number) {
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
  const answers = [{ questionId: question!.id, optionIds: [question!.options[index]!.id] }]
  return applyCodexPromptAnswer(
    prompt!,
    prepareCodexPromptAnswer(prompt!, { kind: 'answers', answers })
  )
}

describe('a picked Codex question option', () => {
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
