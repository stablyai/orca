// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatTrailingRunLive } from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { useNativeChatShownLiveLine } from './use-native-chat-shown-live-line'
import { useNativeChatTranscriptSlots } from './use-native-chat-transcript-slots'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const ask: NativeChatMessage = {
  id: 'ask',
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: 'Run it.' }]
}
const ran: NativeChatMessage = {
  id: 'run',
  role: 'assistant',
  source: 'transcript',
  timestamp: 2,
  blocks: [
    { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, callId: 'c1', state: 'completed' },
    { type: 'tool-result', output: 'ok', callId: 'c1' }
  ]
}
function call(id: string, state: 'running' | 'completed'): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    source: 'transcript',
    timestamp: 3,
    blocks: [
      { type: 'tool-call', name: 'Bash', input: { command: id }, callId: id, state },
      ...(state === 'completed' ? [{ type: 'tool-result' as const, output: 'ok', callId: id }] : [])
    ]
  }
}
const reply: NativeChatMessage = {
  id: 'reply',
  role: 'assistant',
  source: 'transcript',
  timestamp: 4,
  blocks: [{ type: 'text', text: 'Done.' }]
}

function reasoning(state: 'running' | 'completed'): NativeChatMessage {
  return {
    id: 'r1:reasoning',
    role: 'reasoning',
    source: 'transcript',
    timestamp: 3,
    state,
    blocks: [{ type: 'text', text: 'Weighing the output.' }]
  }
}

function renderLine() {
  return renderHook(
    ({ messages, thinking }: { messages: NativeChatMessage[]; thinking: boolean }) =>
      useNativeChatTranscriptSlots({
        messages,
        turnKeys: messages.map(() => 'turn'),
        liveTurnKey: 'turn',
        receipts: new Map(),
        turnStatuses: { active: null, completedByTurn: {} },
        turnDiffs: new Map(),
        expandedTurnKeys: new Set<string>(),
        isWorking: true,
        lifecycleWorking: true,
        line: { tailRow: 'activity', thinking }
      }),
    { initialProps: { messages: [ask, ran], thinking: false } }
  )
}

it('keeps the shown gap line through a reasoning block without re-arming its wait', () => {
  const view = renderLine()
  act(() => {
    vi.advanceTimersByTime(1_500)
  })
  // The quiet run says it in its header; the reasoning row after it moves the line to the bottom.
  expect([view.result.current.liveLine, view.result.current.runThinking]).toEqual([null, true])

  view.rerender({ messages: [ask, ran, reasoning('running')], thinking: true })
  expect(view.result.current.liveLine?.thinking).toBe(true)
  expect(view.result.current.runThinking).toBe(false)
  view.rerender({ messages: [ask, ran, reasoning('completed')], thinking: false })
  expect(view.result.current.liveLine).not.toBeNull()

  // A block that never says "Thinking" leaves the slot alone too.
  view.rerender({
    messages: [ask, ran, reasoning('completed'), reasoning('running')],
    thinking: false
  })
  expect(view.result.current.liveLine).not.toBeNull()
})

it('swaps the shown line for a running call or reply text in one commit, never a frame earlier', () => {
  const view = renderLine()
  act(() => {
    vi.advanceTimersByTime(1_500)
  })
  const shown = () => view.result.current.liveLine !== null || view.result.current.runThinking
  const running = () => nativeChatTrailingRunLive(view.result.current.slots) === 'step'
  const replied = () =>
    view.result.current.slots.some((slot) => slot.kind === 'message' && slot.message.id === 'reply')
  expect(shown()).toBe(true)

  // A call that finished at once updates the run in place, so nothing has replaced the line.
  const fast = [ask, ran, call('c2', 'completed')]
  view.rerender({ messages: fast, thinking: false })
  expect([shown(), running()]).toEqual([true, false])

  view.rerender({ messages: [...fast, call('c3', 'running')], thinking: false })
  expect([shown(), running()]).toEqual([false, true])

  view.rerender({ messages: [...fast, call('c3', 'completed')], thinking: false })
  act(() => {
    vi.advanceTimersByTime(1_500)
  })
  expect(shown()).toBe(true)
  view.rerender({ messages: [...fast, call('c3', 'completed'), reply], thinking: false })
  expect([shown(), replied()]).toEqual([false, true])
})

function line(over: Partial<NativeChatLiveLine> = {}): NativeChatLiveLine {
  return {
    thinking: false,
    stopping: false,
    activityText: null,
    waitingFor: null,
    reasoning: null,
    ...over
  }
}

function renderShown(liveLine: NativeChatLiveLine | null, messages: NativeChatMessage[]) {
  return renderHook(
    (props: { liveLine: NativeChatLiveLine | null; messages: NativeChatMessage[] }) =>
      useNativeChatShownLiveLine(props.liveLine, null, props.messages).line,
    { initialProps: { liveLine, messages } }
  )
}

it('hands a specific line shown since mount straight to the generic line', () => {
  const view = renderShown(line({ waitingFor: 'Claude' }), [ask])
  expect(view.result.current).not.toBeNull()
  view.rerender({ liveLine: line({ thinking: true }), messages: [ask] })
  view.rerender({ liveLine: line(), messages: [ask] })
  expect(view.result.current).not.toBeNull()

  const fromNothing = renderShown(null, [ask])
  fromNothing.rerender({ liveLine: line({ thinking: true }), messages: [ask] })
  fromNothing.rerender({ liveLine: line(), messages: [ask] })
  expect(fromNothing.result.current).not.toBeNull()
})

it('drops the shown line when reply text streams above a queued send', () => {
  const queuedAsk: NativeChatMessage = { ...ask, id: 'next', queued: true, pendingSend: 'queued' }
  const view = renderShown(line(), [ask, ran])
  act(() => {
    vi.advanceTimersByTime(1_500)
  })
  expect(view.result.current).not.toBeNull()
  view.rerender({ liveLine: line(), messages: [ask, ran, queuedAsk] })
  expect(view.result.current).not.toBeNull()
  view.rerender({ liveLine: line(), messages: [ask, ran, reply, queuedAsk] })
  expect(view.result.current).toBeNull()
})
