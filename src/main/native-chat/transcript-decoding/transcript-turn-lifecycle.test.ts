import { expect, it } from 'vitest'
import { decodeClaudeTurnLifecycle } from './transcript-turn-lifecycle'

function assistantLine(record: Record<string, unknown>): string {
  return JSON.stringify({ type: 'assistant', uuid: 'assistant-1', ...record })
}

it('keeps a turn working through Code Mode REPL tool records', () => {
  const virtual = assistantLine({
    isVirtual: true,
    message: {
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      content: [{ type: 'tool_use', id: 'repl_123', name: 'Bash' }]
    }
  })
  const syntheticRepl = assistantLine({
    message: {
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      content: [{ type: 'tool_use', id: 'repl_456', name: 'Read' }]
    }
  })

  expect(decodeClaudeTurnLifecycle(virtual, 'fallback')).toBeNull()
  expect(decodeClaudeTurnLifecycle(syntheticRepl, 'fallback')).toBeNull()
})

it('still completes on a real assistant end_turn', () => {
  const line = assistantLine({
    message: {
      model: 'claude-opus-4-1',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Done.' }]
    }
  })

  expect(decodeClaudeTurnLifecycle(line, 'fallback')).toMatchObject({
    state: 'completed',
    turnId: 'assistant-1'
  })
})
