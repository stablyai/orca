import { describe, expect, it } from 'vitest'
import { parseCodexQuestionReplies } from './native-chat-codex-question-replies'

const open = '<send_user_message_question_reply>'
const close = '</send_user_message_question_reply>'

describe('parseCodexQuestionReplies', () => {
  it('keeps each Codex question paired with its exact answer, in order', () => {
    const text = String.raw`${open}
[{"questionItemId":"[\"request_user_input_async\",\"call_demo\",0]","question":"Branch?","answer":"Use \"stable\"."},{"question":"Tests?\nWhich ones?","answer":"Unit\nthen integration"}]
${close}`
    expect(parseCodexQuestionReplies(text)).toEqual([
      { question: 'Branch?', answer: 'Use "stable".' },
      { question: 'Tests?\nWhich ones?', answer: 'Unit\nthen integration' }
    ])
  })

  it('never drops surrounding text or a malformed sibling by showing a partial reply', () => {
    const item = '{"question":"Branch?","answer":"stable"}'
    for (const text of [
      `Explain ${open}[${item}]${close}`,
      `${open}[${item}]${close} please`,
      `${open}[${item}]`,
      `${open}${item}${close}`,
      `${open}[]${close}`,
      `${open}[${item},]${close}`,
      `${open}[${item},{"question":"Tests?","answer":"Unit","notes":"Keep me"}]${close}`,
      `${open}[${item},{"question":"Tests?","answer":false}]${close}`,
      `${open}[${item},{"question":"Tests?","answer":" "}]${close}`
    ]) {
      expect(parseCodexQuestionReplies(text)).toBeNull()
    }
  })
})
