import { expect, it } from 'vitest'
import { codexRecapAnswer } from './codex-compaction-recap'

it('accepts only the completed temporary turn and keeps commentary and tool records out of the recap', () => {
  const turn = {
    id: 'child-turn',
    status: 'completed',
    items: [
      { type: 'agentMessage', phase: 'commentary', text: 'preparing' },
      { type: 'commandExecution', text: 'output' },
      { type: 'agentMessage', phase: 'final_answer', text: 'Keep the calendar local.' }
    ]
  }
  expect(codexRecapAnswer(turn, 'child-turn')).toBe('Keep the calendar local.')
  const streamed = new Map([
    ['child-turn', 'Older answer'],
    ['parent-turn', 'Other answer']
  ])
  expect(codexRecapAnswer({ ...turn, items: [] }, 'child-turn', streamed)).toBe('Older answer')
  expect(codexRecapAnswer(turn, 'child-turn', streamed)).toBe('Keep the calendar local.')
  expect(() => codexRecapAnswer({ ...turn, items: [] }, 'parent-turn', streamed)).toThrow()
  expect(() => codexRecapAnswer(turn, 'parent-turn')).toThrow()
  expect(() => codexRecapAnswer({ ...turn, status: 'interrupted' }, 'child-turn')).toThrow()
})
