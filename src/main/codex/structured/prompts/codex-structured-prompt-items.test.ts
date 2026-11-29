import { expect, it } from 'vitest'
import { codexQuestionItems } from './codex-structured-prompt-items'

it('takes a free-text answer when Codex marks the question, not an option, as other', () => {
  const items = codexQuestionItems({
    threadId: 'thread',
    promptKey: 'prompt',
    params: {
      questions: [
        {
          id: 'q1',
          header: 'Pick one',
          question: 'Which approach should we take?',
          isOther: true,
          options: [
            { label: 'Keep the current one', description: 'no change' },
            { label: 'Rewrite it', description: 'bigger change' }
          ]
        }
      ]
    }
  })

  expect(items).toHaveLength(1)
  // Codex carries isOther on the question, so the predefined options stay answerable and the
  // free-text field is offered next to them.
  expect(items[0]?.body.freeTextQuestionId).toBe('q1')
  expect(items[0]?.body.options.map((option) => option.label)).toEqual([
    'Keep the current one',
    'Rewrite it'
  ])
})
