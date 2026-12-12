import { describe, expect, it } from 'vitest'
import { isValidAgentSessionQuestionAnswers } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { structuredQuestionAnswers } from '../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import { claudeQuestionItems } from './claude-structured-prompt-items'
import { buildClaudePromptReply } from './claude-structured-prompt-replies'

function askUserQuestion() {
  const prompt = new ClaudePromptRegistry().register({
    requestId: 'request-1',
    toolName: 'AskUserQuestion',
    toolUseId: 'tool-1',
    input: {
      questions: [
        {
          question: 'Which database?',
          header: 'Database',
          multiSelect: false,
          options: [{ label: 'Postgres' }, { label: 'SQLite' }]
        },
        {
          question: 'Which features?',
          header: 'Features',
          multiSelect: true,
          options: [{ label: 'Auth' }, { label: 'Billing' }]
        },
        {
          question: 'Which region?',
          header: 'Region',
          multiSelect: false,
          options: [{ label: 'US' }, { label: 'EU' }]
        }
      ]
    },
    suggestions: [],
    settle: () => {}
  })
  if (!prompt) {
    throw new Error('expected a Claude question prompt')
  }
  const [item] = claudeQuestionItems({ sessionId: 'session-1', prompt })
  return { prompt, body: item!.body, questions: item!.body.questions! }
}

describe('Claude question replies', () => {
  it('journals a grouped ask under its first question', () => {
    expect(askUserQuestion().body.question).toBe('Which database?')
  })

  it('submits a partly answered set, leaving skipped questions out as Claude does', () => {
    const { prompt, questions } = askUserQuestion()
    // The card's selections: database answered, features skipped, region typed.
    const answers = structuredQuestionAnswers(questions, [
      { indices: [1], other: '' },
      { indices: [], other: '' },
      { indices: [], other: 'Asia' }
    ])

    expect(answers).not.toBeNull()
    expect(isValidAgentSessionQuestionAnswers(questions, answers!)).toBe(true)
    expect(buildClaudePromptReply(prompt, { kind: 'answers', answers: answers! })).toEqual({
      behavior: 'allow',
      updatedInput: {
        ...prompt.input,
        answers: { 'Which database?': 'SQLite', 'Which region?': 'Asia' }
      },
      toolUseID: 'tool-1'
    })
  })

  it('gives the Other field a multiline answer so a list can keep its line breaks', () => {
    const { prompt, questions } = askUserQuestion()
    const body = claudeQuestionItems({ sessionId: 'session-1', prompt })[0]!.body

    expect(questions.map((question) => question.freeTextInput)).toEqual([
      { multiline: true, submitOnEnter: true },
      { multiline: true, submitOnEnter: true },
      { multiline: true, submitOnEnter: true }
    ])
    // The legacy top-level fields mirror the only question when there is just one.
    const single = claudeQuestionItems({
      sessionId: 'session-1',
      prompt: new ClaudePromptRegistry().register({
        requestId: 'request-2',
        toolName: 'AskUserQuestion',
        toolUseId: 'tool-2',
        input: {
          questions: [
            {
              question: 'Which database?',
              header: 'Database',
              multiSelect: false,
              options: [{ label: 'Postgres' }, { label: 'SQLite' }]
            }
          ]
        },
        suggestions: [],
        settle: () => {}
      })!
    })[0]!.body
    expect(single.freeTextInput).toEqual({ multiline: true, submitOnEnter: true })
    expect(body.questions).toHaveLength(3)
  })

  it('refuses a set with nothing answered', () => {
    const { prompt, questions } = askUserQuestion()
    const skipped = questions.map((question) => ({ questionId: question.id, optionIds: [] }))

    expect(structuredQuestionAnswers(questions, [])).toBeNull()
    expect(isValidAgentSessionQuestionAnswers(questions, skipped)).toBe(false)
    expect(() => buildClaudePromptReply(prompt, { kind: 'answers', answers: skipped })).toThrow(
      /leaves every question/
    )
  })

  it('sends each picked option with its description, cut to 1 KiB', () => {
    const long = 'é'.repeat(2000)
    const prompt = new ClaudePromptRegistry().register({
      requestId: 'request-2',
      toolName: 'AskUserQuestion',
      toolUseId: 'tool-2',
      input: {
        questions: [
          {
            question: 'Which features?',
            header: 'Features',
            multiSelect: true,
            options: [
              { label: 'Auth', description: 'Sign-in with SSO' },
              { label: 'Billing', description: long },
              { label: 'Search' }
            ]
          }
        ]
      },
      suggestions: [],
      settle: () => {}
    })
    const [item] = claudeQuestionItems({ sessionId: 'session-1', prompt: prompt! })
    const [question] = item!.body.questions!
    const optionIds = question!.options.map((option) => option.id)

    // 1024 bytes less "Billing — " and "…" leaves 1009, so 504 two-byte characters fit whole.
    const billing = `Billing — ${'é'.repeat(504)}…`
    expect(Buffer.byteLength(billing, 'utf8')).toBe(1023)
    expect(
      buildClaudePromptReply(prompt!, {
        kind: 'answers',
        answers: [{ questionId: question!.id, optionIds }]
      })
    ).toMatchObject({
      updatedInput: {
        answers: { 'Which features?': ['Auth — Sign-in with SSO', billing, 'Search'] }
      }
    })
  })
})
