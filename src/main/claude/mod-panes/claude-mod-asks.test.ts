import { expect, it, vi } from 'vitest'
import type { AgentSessionModAsk } from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { openModAsks } from '../../../shared/agent-session/mod-panes/answer-mod-ask'
import { ClaudeModAsks } from './claude-mod-asks'

it('lets a mod write the clipboard only as the result of a press, in the window that pressed', async () => {
  const asked: { reader: string | null; ask: AgentSessionModAsk }[] = []
  const asks = new ClaudeModAsks((askId, reader, ask) => {
    asked.push({ reader, ask })
    queueMicrotask(() => asks.answer(askId, asks.claim(askId) ?? '', { done: true }))
    return true
  }, vi.fn())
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
  const asks = new ClaudeModAsks((askId) => ids.push(askId) > 0, vi.fn())
  const { signal } = new AbortController()
  const first = asks.take('ui_prompt_fill', { text: 'a' }, signal)
  const claimId = asks.claim(ids[0]) ?? ''
  expect([claimId !== '', asks.claim(ids[0])]).toEqual([true, undefined])
  // Only the window that holds it may say how it went.
  asks.answer(ids[0], 'another', { done: false })
  asks.answer(ids[0], claimId, { done: true })
  expect(await first).toEqual({ filled: true })

  const late = asks.take('ui_prompt_fill', { text: 'b' }, signal)
  vi.advanceTimersByTime(3_000)
  expect(asks.claim(ids[1])).toBeUndefined()
  vi.advanceTimersByTime(1_500)
  expect(await late).toEqual({ filled: false })
  vi.useRealTimers()
})

it('keeps a window from acting on an ask cancelled while its claim is answered', async () => {
  const run = vi.fn(async () => ({ done: true }))
  for (const cancels of [true, false]) {
    let askId = ''
    const asks: ClaudeModAsks = new ClaudeModAsks(
      (id) => Boolean((askId = id)),
      (id) => window.ended(id)
    )
    const cancel = new AbortController()
    const window = openModAsks(async (operation) => {
      if (operation.action === 'claim') {
        const claimId = asks.claim(operation.askId)
        if (cancels) {
          cancel.abort()
        }
        return { status: 'ok', claimId }
      }
      if (operation.action === 'answer') {
        asks.answer(operation.askId, operation.claimId, operation)
      }
      return { status: 'ok' }
    })
    const taken = asks.take('ui_prompt_fill', { text: 'a' }, cancel.signal)
    await window.answer(askId, run)
    expect(await taken).toEqual({ filled: !cancels })
    expect(run).toHaveBeenCalledTimes(cancels ? 0 : 1)
  }
})

it('leaves an ask to another window when the first can no longer act on it', async () => {
  const claimed: string[] = []
  const windowOf = (name: string): ReturnType<typeof openModAsks> =>
    openModAsks(async ({ action }) => {
      claimed.push(`${name} ${action}`)
      return { status: 'ok', claimId: 'claim' }
    })
  const run = async (): Promise<{ done: boolean }> => ({ done: true })
  await windowOf('phone').answer('ask', run, { able: () => false })
  await windowOf('desktop').answer('ask', run)
  expect(claimed).toEqual(['desktop claim', 'desktop answer'])
})
