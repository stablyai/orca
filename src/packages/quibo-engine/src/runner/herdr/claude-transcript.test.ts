import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseClaudeTranscript } from './claude-transcript'

it('reads the final reply and prices each response once from a Claude session transcript', () => {
  const sample = readFileSync(join(__dirname, '__fixtures__', 'claude-session.jsonl'), 'utf8')
  // msg_A $0.021012 counted once across three blocks, sidechain $0.001, synthetic $0, msg_C $0.006508.
  expect(parseClaudeTranscript(sample)).toEqual({
    summary: 'Added `greet()` and committed it on the ticket branch.',
    cost: 0.02852
  })
})

it('reads a question asked through the tool as the final message', () => {
  const block = (content: unknown) => JSON.stringify({ type: 'assistant', message: { content } })
  const asked = {
    type: 'tool_use',
    name: 'AskUserQuestion',
    input: {
      questions: [{ question: 'Which region?', options: [{ label: 'eu' }, { label: 'us' }] }]
    }
  }
  const transcript = [block([{ type: 'text', text: 'Looking.' }]), block([asked])].join('\n')
  expect(parseClaudeTranscript(transcript).summary).toBe('Which region?\n- eu\n- us')
})
