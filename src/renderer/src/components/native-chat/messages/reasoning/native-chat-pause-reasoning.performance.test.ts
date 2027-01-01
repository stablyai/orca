// @vitest-environment happy-dom
// Perf contract (#71605): a closed Thinking line holds the words of its pause's thoughts without joining
// them. It once joined every earlier thought again on each streamed update of the newest one.
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import {
  nativeChatPauseReasoning,
  nativeChatReasoningDisclosureKey
} from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { useNativeChatTranscriptTail } from '../../conversation/slots/native-chat-transcript-tail-row'
import { NativeChatToolRun } from '../../tools/runs/NativeChatToolRun'
import {
  NativeChatDisclosureContext,
  type NativeChatDisclosureStore
} from '../disclosure/native-chat-disclosure-store'
import { NativeChatReplyRevealsContext } from '../../markdown/native-chat-reply-reveals'
import { useNativeChatPacedText } from '../../markdown/use-native-chat-paced-text'
import { NativeChatTurnActivityLine } from './NativeChatTurnActivityLine'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  cleanup()
})

const thought = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'reasoning',
  blocks: [{ type: 'text', text }],
  timestamp: 1,
  source: 'transcript'
})

const line = (first: NativeChatMessage, newest: string) =>
  createElement(NativeChatTurnActivityLine, {
    line: nativeChatLiveLine({
      draws: true,
      thinking: true,
      startedAt: 1,
      reasoning: () => nativeChatPauseReasoning([first, thought('b', newest)])
    })!
  })

it.each([300, 3_000])('joins no earlier words of %i pieces while closed', (pieces) => {
  const words = 'reading '.repeat(pieces)
  const first = thought('a', words)
  const view = render(line(first, 'x'))
  const join = Array.prototype.join
  let joined = 0
  vi.spyOn(Array.prototype, 'join').mockImplementation(function (this: unknown[], by?: string) {
    const text = join.call(this, by)
    joined += this.includes(words) ? text.length : 0
    return text
  })
  for (let frame = 2; frame <= 11; frame += 1) {
    view.rerender(line(first, 'x'.repeat(frame)))
  }
  expect(joined).toBe(0)

  fireEvent.click(view.getByRole('button'))
  expect(joined).toBeGreaterThan(words.length)
})

/** Counts each row read by position, as any scan of the list does. */
function countReads(rows: NativeChatMessage[], reads: { count: number }): NativeChatMessage[] {
  return new Proxy(rows, {
    get(target, key, receiver) {
      reads.count += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
      return Reflect.get(target, key, receiver)
    }
  })
}

const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  state: 'running' | 'completed' = 'completed'
): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: 1,
  source: 'transcript',
  state,
  journalRevision: 1
})
const history = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    row(`row-${index}`, index === count - 1 || index % 2 === 0 ? 'user' : 'assistant', 'Words.')
  )
const thoughts = (count: number) => [
  row('earlier', 'assistant', 'Words.'),
  row('ask', 'user', 'Words.'),
  ...Array.from({ length: count - 1 }, (_, index) => row(`row-${index}`, 'reasoning', 'Words.'))
]
const FENCE = ['`', '``', '```', '```ts', '```ts\n', '```ts\na', '```ts\nab', '```ts\nab']
// Each streamed token asks whether the reply draws yet. Asked of every row, a long chat would pay for
// its whole history on each one.
const CHATS = [
  { name: 'a held reply after history', before: history, role: 'assistant', tokens: FENCE },
  { name: 'a thought after thoughts', before: thoughts, role: 'reasoning', tokens: FENCE }
] as const

it.each(CHATS.flatMap((chat) => [300, 3_000, 30_000].map((count) => ({ ...chat, count }))))(
  'streams $name over $count rows without reading them',
  ({ before, role, tokens, count }) => {
    const earlier = before(count)
    const liveTurnKey = earlier.findLast((each) => each.role === 'user')!.id
    const opensAt = earlier.findIndex(({ id }) => id === liveTurnKey)
    const turnKeys = [...earlier, null].map((each, at) =>
      each === null || at >= opensAt ? liveTurnKey : each.id
    )
    const live = { count: 0 }
    const saved = { count: 0 }
    const streamed = (text: string) => [...earlier, row('reply', role, text, 'running')]
    const structureMessages = countReads(streamed(''), saved)
    const turnStatuses = { active: null, completedByTurn: {} }
    const view = renderHook(
      ({ text }: { text: string }) =>
        useNativeChatTranscriptTail(true, null, {
          shown: { messages: countReads(streamed(text), live), turnKeys, structureMessages },
          unresolvedRowIds: undefined,
          liveTurnKey,
          deliveryNotices: undefined,
          inSubagent: false,
          agent: 'claude',
          turnStatuses
        }),
      { initialProps: { text: tokens[0] } }
    )
    const held = role === 'assistant'
    expect(view.result.current).toMatchObject({
      heldReply: held ? earlier.length : -1,
      waitingFor: held ? 'Claude' : null
    })
    const layoutRead = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    const timer = vi.spyOn(window, 'setTimeout')
    const frame = vi.spyOn(window, 'requestAnimationFrame')
    saved.count = 0
    const liveReads = tokens.slice(1).map((text) => {
      live.count = 0
      view.rerender({ text })
      return live.count
    })
    expect(view.result.current).toMatchObject({ heldReply: -1, waitingFor: null })
    expect(saved.count).toBe(0)
    expect(Math.max(...liveReads)).toBeLessThanOrEqual(12)
    expect(layoutRead).not.toHaveBeenCalled()
    expect(timer).not.toHaveBeenCalled()
    expect(frame).not.toHaveBeenCalled()
  }
)

// A finished reply that draws nothing once left its working turn on "Waiting for Claude…" for good.
it.each([
  { text: '', state: 'completed', held: false },
  { text: ' \n', state: 'completed', held: false },
  { text: 'NO_REPLY', state: 'completed', held: false },
  { text: '```ts\n', state: 'running', held: true },
  { text: 'NO_RE', state: 'running', held: true },
  // A silent reply under a command leaves the command's line standing until the turn ends.
  { text: 'NO_REPLY', state: 'completed', held: true, under: true }
] as const)('holds a first reply only while it grows: %j', ({ text, state, held, ...turn }) => {
  const under = 'under' in turn
  const rows = [
    row('ask', 'user', 'Words.'),
    ...(under ? [row('earlier', 'assistant', 'Words.')] : []),
    row('reply', 'assistant', text, state)
  ]
  const { result } = renderHook(() =>
    useNativeChatTranscriptTail(true, null, {
      shown: { messages: rows, turnKeys: rows.map(() => 'ask'), structureMessages: rows },
      unresolvedRowIds: undefined,
      liveTurnKey: 'ask',
      deliveryNotices: undefined,
      inSubagent: false,
      agent: 'claude',
      turnStatuses: { active: null, completedByTurn: {} }
    })
  )
  expect(result.current).toMatchObject({
    heldReply: held ? rows.length - 1 : -1,
    waitingFor: held && !under ? 'Claude' : null
  })
})

it.each([10, 100])('reads no thought of %i settled groups when something else opens', (count) => {
  const listeners = new Set<() => void>()
  let thoughtReads = 0
  const store: NativeChatDisclosureStore = {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    read: (key) => {
      thoughtReads += key.startsWith(nativeChatReasoningDisclosureKey('')) ? 1 : 0
      return undefined
    },
    write: () => {},
    toolRunMeasurements: new Map(),
    reasoningScroll: new Map()
  }
  const runs = Array.from({ length: count }, (_, index) =>
    createElement(NativeChatToolRun, {
      key: index,
      blocks: [
        { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, callId: `${index}` },
        { type: 'tool-result', output: 'ok', callId: `${index}` }
      ],
      expandSignal: false,
      activeTurnIsWorking: false,
      disclosureId: `run-${index}`
    })
  )
  render(createElement(NativeChatDisclosureContext.Provider, { value: store }, runs))
  expect(listeners.size).toBe(count)
  thoughtReads = 0
  listeners.forEach((notify) => notify())
  expect(thoughtReads).toBe(0)
})

// A one-word reply's wait once outlived it, and drew the settled or longer reply again for nothing.
it.each([
  { name: 'settled', next: { text: 'OK.', streaming: false, working: false }, timers: 0 },
  { name: 'grown', next: { text: 'OK. Next', streaming: true, working: true }, timers: 0 },
  // Another row below it ends the reply, not the turn, so Thinking still waits.
  { name: 'been followed', next: { text: 'OK.', streaming: false, working: true }, timers: 1 }
])('leaves $timers opening timers once a one-word reply has $name', ({ next, timers }) => {
  vi.useFakeTimers()
  const set = vi.spyOn(globalThis, 'setTimeout')
  const clear = vi.spyOn(globalThis, 'clearTimeout')
  const openingTimers = () =>
    set.mock.results.filter(
      ({ value }, index) =>
        set.mock.calls[index]![1] === 650 && !clear.mock.calls.some(([timer]) => timer === value)
    ).length
  const reveals = { begun: new Set(['reply']), drawn: new Map() }
  let renders = 0
  const view = renderHook(
    ({ text, streaming, working }: typeof next) => {
      renders += 1
      return useNativeChatPacedText('reply', text, streaming, { current: null }, undefined, working)
    },
    {
      initialProps: { text: 'OK.', streaming: true, working: true },
      wrapper: ({ children }) =>
        createElement(NativeChatReplyRevealsContext, { value: reveals }, children)
    }
  )
  // Past the reply's own fade, so only the opening wait is left.
  act(() => vi.advanceTimersByTime(400))
  expect(openingTimers()).toBe(1)
  view.rerender(next)
  expect(openingTimers()).toBe(timers)
  if (!next.working) {
    const settled = renders
    act(() => vi.advanceTimersByTime(1_000))
    expect(renders).toBe(settled)
  }
})
