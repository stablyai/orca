import { expect, it } from 'vitest'
import type { AgentSessionModAsk } from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { ClaudeModAsks } from './claude-mod-asks'

it('lets a mod write the clipboard only as the result of a press, in the window that pressed', async () => {
  const asked: { reader: string | null; ask: AgentSessionModAsk }[] = []
  const asks = new ClaudeModAsks((askId, reader, ask) => {
    asked.push({ reader, ask })
    queueMicrotask(() => asks.answer(askId, { done: true }))
    return true
  })
  const { signal } = new AbortController()
  expect(await asks.take('ui_copy', { text: 'a' }, signal)).toEqual({ copied: false })
  expect(await asks.take('ui_copy', { text: 'a', answers_press: 'made-up' }, signal)).toEqual({
    copied: false
  })
  expect(asked).toEqual([])

  const press = asks.pressed('window-1')
  expect(await asks.take('ui_copy', { text: 'a', answers_press: press }, signal)).toEqual({
    copied: true
  })
  expect(asked).toEqual([{ reader: 'window-1', ask: { kind: 'copy', text: 'a' } }])
})
