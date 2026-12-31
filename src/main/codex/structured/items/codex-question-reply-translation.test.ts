import { expect, it } from 'vitest'
import { codexJournalItem } from './codex-structured-item-translation'

it('formats a structured Codex user question reply as quote and answer', () => {
  const reply = `<send_user_message_question_reply>
${JSON.stringify([
  {
    questionItemId: JSON.stringify(['request_user_input_async', 'call_demo', 0]),
    question: 'Which branch should I use?',
    answer: 'Use the release branch.'
  }
])}
</send_user_message_question_reply>`
  const result = codexJournalItem({
    type: 'userMessage',
    id: 'user-1',
    content: [{ type: 'text', text: reply }]
  } as never)
  expect(result.body).toEqual({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: '> Which branch should I use?\n\nUse the release branch.' }]
  })
})
