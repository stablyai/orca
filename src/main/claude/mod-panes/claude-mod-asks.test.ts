import { expect, it, vi } from 'vitest'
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

it('lets one window act on an ask, and none once it is nearly over', async () => {
  vi.useFakeTimers()
  const ids: string[] = []
  const asks = new ClaudeModAsks((askId) => ids.push(askId) > 0)
  const { signal } = new AbortController()
  const first = asks.take('ui_prompt_fill', { text: 'a' }, signal)
  expect([asks.claim(ids[0]), asks.claim(ids[0])]).toEqual([true, false])
  asks.answer(ids[0], { done: true })
  expect(await first).toEqual({ filled: true })

  const late = asks.take('ui_prompt_fill', { text: 'b' }, signal)
  vi.advanceTimersByTime(3_000)
  expect(asks.claim(ids[1])).toBe(false)
  vi.advanceTimersByTime(1_500)
  expect(await late).toEqual({ filled: false })
  vi.useRealTimers()
})
