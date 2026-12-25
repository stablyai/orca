import { describe, expect, it } from 'vitest'
import { grokRequest } from './grok-requests'
import { RespondToQuestionParams } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'

describe('grokRequest multi-question cards', () => {
  it('accepts and replies to a 5-question ask_user_question prompt end-to-end', () => {
    const questions = Array.from({ length: 5 }, (_, index) => ({
      question: `Question ${index + 1}?`,
      multiSelect: false,
      options: [{ label: `Choice A${index + 1}` }, { label: `Choice B${index + 1}` }]
    }))

    const presentation = grokRequest('_x.ai/ask_user_question', {
      sessionId: 'session-1',
      toolCallId: 'call-5q',
      questions
    })
    expect(presentation?.body.kind).toBe('question')
    if (presentation?.body.kind !== 'question') {
      throw new Error('Expected question presentation')
    }
    expect(presentation.body.questions).toHaveLength(5)

    const answers = presentation.body.questions!.map((question) => ({
      questionId: question.id,
      optionIds: [question.options[1]!.id]
    }))
    expect(
      RespondToQuestionParams.safeParse({
        envelope: {
          sessionId: 'session-1',
          clientOperationId: 'op-5q',
          expectedRuntimeFence: 1,
          payloadFingerprint: '0'.repeat(64)
        },
        itemId: 'item-1',
        expectedRevision: 1,
        answers
      }).success
    ).toBe(true)

    expect(presentation.reply({ kind: 'answers', answers })).toEqual({
      outcome: 'accepted',
      answers: {
        'Question 1?': 'Choice B1',
        'Question 2?': 'Choice B2',
        'Question 3?': 'Choice B3',
        'Question 4?': 'Choice B4',
        'Question 5?': 'Choice B5'
      }
    })
  })
})
