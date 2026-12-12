import { expect, it } from 'vitest'
import { checkView } from './message-agent-views'

it('renders a file-based reply for a question in the default check view', () => {
  const result = {
    messages: [{ id: 'msg_1', type: 'question', from_handle: 'term_sender', body: 'Any updates?' }],
    count: 1
  }
  const view = checkView('term_reader')
  expect(view.text?.(view.fields(result), result)).toMatch(
    /orchestration reply --id msg_1 --from term_reader --body-file <path>$/
  )
})
