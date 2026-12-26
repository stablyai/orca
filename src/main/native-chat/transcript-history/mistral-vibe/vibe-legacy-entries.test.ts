import { expect, it } from 'vitest'
import { vibeHistoryMessages } from './vibe-history-messages'
import { createVibeLegacyMessageCounter, vibeLegacyEntries } from './vibe-legacy-entries'

it('counts a log as its full projection lists it', () => {
  const call = (id: string) => ({ id, function: { name: 'read_file', arguments: '{}' } })
  const records = [
    { role: 'system', content: 'prompt' },
    { role: 'user', content: 'Question' },
    { role: 'user', content: 'hidden middleware note', injected: true },
    { role: 'user', content: 'ls output', injected: true, manual_shell: { command: 'ls' } },
    { role: 'user', content: '' },
    { role: 'assistant', content: 'Answer', reasoning_content: 'Thinking' },
    { role: 'assistant', content: '', tool_calls: [call('a'), call('b'), call('')] },
    { role: 'tool', tool_call_id: 'a', content: 'first result' },
    { role: 'tool', tool_call_id: 'a', content: '' },
    { role: 'tool', tool_call_id: 'b', content: 'second result' },
    { role: 'tool', tool_call_id: 'orphan', content: 'unmatched result' },
    { content: 'Role omitted' },
    { role: 'user', content: 'summary', context_boundary: 'compaction' }
  ]
  const counter = createVibeLegacyMessageCounter()
  records.forEach((record, index) => counter.add(record, index))

  // Question, shell call + result, Answer, three calls, b's result, orphan call + result, Role omitted.
  expect(counter.count()).toBe(11)
  expect(
    vibeHistoryMessages(vibeLegacyEntries(records, 0)).filter(
      (message) => message.role !== 'reasoning'
    ).length
  ).toBe(11)
})
