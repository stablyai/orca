// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { useNativeChatShownLiveLine } from './use-native-chat-shown-live-line'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const tick = () => act(() => void vi.advanceTimersByTime(1_500))
function msg(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return { id, role, source: 'transcript', timestamp: 1, blocks: [{ type: 'text', text }] }
}
const ask = msg('ask', 'user', 'Run it.')
const reply = msg('reply', 'assistant', 'Done.')
const completed = (id: string): NativeChatMessage => ({
  ...msg(id, 'assistant', ''),
  blocks: [
    { type: 'tool-call', name: 'Bash', input: { command: id }, callId: id, state: 'completed' },
    { type: 'tool-result', output: 'ok', callId: id }
  ]
})
const ran = completed('c1')
const reasoning = (state: 'running' | 'completed'): NativeChatMessage => ({
  ...msg('r1:reasoning', 'reasoning', 'Weighing.'),
  state
})
const line = (over?: Partial<NativeChatLiveLine>): NativeChatLiveLine => ({
  thinking: false,
  stopping: false,
  activityText: null,
  waitingFor: null,
  reasoning: null,
  ...over
})

type Args = [NativeChatLiveLine | null, NativeChatMessage[], ('step' | 'gap' | null)?, string?]
const renderShown = (...initialProps: Args) =>
  renderHook((a: Args) => useNativeChatShownLiveLine(a[0], a[2] ?? null, a[1], a[3] ?? 'a'), {
    initialProps
  })

it('keeps the shown gap line across a fast completed call and reasoning blocks without re-arming its wait', () => {
  const view = renderShown(line(), [ask, ran], 'gap')
  const cur = () => view.result.current
  tick()
  expect(cur()).toEqual({ line: null, runThinking: true })

  const fast = [ask, ran, completed('c2')]
  view.rerender([line(), fast, 'gap'])
  expect(cur()).toEqual({ line: null, runThinking: true })

  view.rerender([line({ thinking: true }), [...fast, reasoning('running')], 'gap'])
  expect([cur().line?.thinking, cur().runThinking]).toEqual([true, false])
  view.rerender([line(), [...fast, reasoning('completed')]])
  expect(cur().line).not.toBeNull()
  view.rerender([line(), [...fast, reasoning('completed'), reasoning('running')]])
  expect(cur().line).not.toBeNull()
})

it('hands a specific line shown since mount straight to the generic line', () => {
  for (const first of [line({ waitingFor: 'Claude' }), null]) {
    const view = renderShown(first, [ask])
    expect(view.result.current.line !== null).toBe(first !== null)
    view.rerender([line({ thinking: true }), [ask]])
    view.rerender([line(), [ask]])
    expect(view.result.current.line).not.toBeNull()
  }
})

it('drops the shown line when reply text streams above a queued send', () => {
  const queuedAsk: NativeChatMessage = { ...ask, id: 'next', queued: true, pendingSend: 'queued' }
  const view = renderShown(line(), [ask, ran])
  tick()
  expect(view.result.current.line).not.toBeNull()
  view.rerender([line(), [ask, ran, queuedAsk]])
  expect(view.result.current.line).not.toBeNull()
  view.rerender([line(), [ask, ran, reply, queuedAsk]])
  expect(view.result.current.line).toBeNull()
})

it('waits again in a switched chat and drops the line under a reply that ends in an image', () => {
  const view = renderShown(line(), [ask, ran])
  tick()
  view.rerender([line(), [msg('ask2', 'user', 'Go.')], null, 'b'])
  expect(view.result.current.line).toBeNull()
  tick()
  const pictured: NativeChatMessage = {
    ...reply,
    blocks: [...reply.blocks, { type: 'image-ref', url: 'x.png' }]
  }
  view.rerender([line(), [ask, ran, pictured], null, 'b'])
  expect(view.result.current.line).toBeNull()
})
