import { describe, expect, it } from 'vitest'
import {
  agentSessionPromptQuestions,
  isValidAgentSessionQuestionAnswers
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { CODEX_USER_INPUT_METHOD, CodexPromptRegistry } from './codex-prompt-registry'
import { codexQuestionItems } from './codex-structured-prompt-items'
import { applyCodexPromptAnswer, prepareCodexPromptAnswer } from './codex-structured-prompt-replies'

describe('a Codex request_user_input question', () => {
  it('takes a typed "Other" answer alongside its options and replies with it', () => {
    // Shape of ToolRequestUserInputParams from codex-rs app-server-protocol v2.
    const params = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      isBlocking: true,
      questions: [
        {
          id: 'database',
          header: 'Database',
          question: 'Which database?',
          isOther: true,
          isSecret: false,
          options: [
            { label: 'SQLite', description: 'Embedded' },
            { label: 'Postgres', description: 'Server' }
          ]
        }
      ]
    }
    const [item] = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
    const [question] = agentSessionPromptQuestions(item!.body)
    expect(question!.options.map((option) => option.label)).toEqual(['SQLite', 'Postgres'])
    const answers = [{ questionId: question!.id, optionIds: [], other: 'DuckDB' }]
    expect(isValidAgentSessionQuestionAnswers([question!], answers)).toBe(true)

    const prompt = new CodexPromptRegistry().register({
      id: 7,
      method: CODEX_USER_INPUT_METHOD,
      params
    })
    const prepared = prepareCodexPromptAnswer(prompt!, { kind: 'answers', answers })
    expect(applyCodexPromptAnswer(prompt!, prepared)).toEqual({
      answers: { database: { answers: ['DuckDB'] } }
    })
  })

  it('shows only its options when isOther is false', () => {
    const params = {
      questions: [
        {
          id: 'database',
          question: 'Which database?',
          isOther: false,
          options: [{ label: 'SQLite' }, { label: 'Postgres' }]
        }
      ]
    }
    const [item] = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
    expect(item!.body.options.map((option) => option.label)).toEqual(['SQLite', 'Postgres'])
    expect(item!.body.freeTextQuestionId).toBeUndefined()
  })
})
