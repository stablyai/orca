// @vitest-environment happy-dom
// Perf contract (#71605): a closed Thinking line holds the words of its pause's thoughts without joining
// them. It once joined every earlier thought again on each streamed update of the newest one.
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { nativeChatPauseReasoning } from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { useNativeChatTranscriptTail } from '../../conversation/slots/native-chat-transcript-tail-row'
import { NativeChatTurnActivityLine } from './NativeChatTurnActivityLine'

afterEach(() => {
  vi.restoreAllMocks()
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

// Each streamed token asks whether the reply draws yet. Asked of every row, a long chat would pay for
// its whole history on each one.
it.each([300, 3_000, 30_000])('finds the held reply from the end of %i rows', (count) => {
  const opening = Array.from({ length: count }, (_, index): NativeChatMessage => ({
    id: `row-${index}`,
    role: index === count - 1 || index % 2 === 0 ? 'user' : 'assistant',
    blocks: [{ type: 'text', text: 'Earlier words.' }],
    timestamp: index,
    source: 'transcript',
    state: 'completed',
    journalRevision: 1
  }))
  const liveTurnKey = opening.at(-1)!.id
  const turnKeys = [...opening.map(({ id }) => id), liveTurnKey]
  let rowsRead = 0
  const streamed = (text: string): readonly NativeChatMessage[] =>
    new Proxy(
      [
        ...opening,
        {
          id: 'reply',
          role: 'assistant',
          blocks: [{ type: 'text', text }],
          timestamp: count,
          source: 'transcript',
          state: 'running',
          journalRevision: 1
        } satisfies NativeChatMessage
      ],
      {
        get(rows, key, receiver) {
          rowsRead += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
          return Reflect.get(rows, key, receiver)
        }
      }
    )
  const structureMessages = [...streamed('')]
  const turnStatuses = { active: null, completedByTurn: {} }
  const view = renderHook(
    ({ text }) =>
      useNativeChatTranscriptTail(true, null, {
        shown: { messages: streamed(text), turnKeys, structureMessages },
        unresolvedRowIds: undefined,
        liveTurnKey,
        deliveryNotices: undefined,
        inSubagent: false,
        agent: 'claude',
        turnStatuses
      }),
    { initialProps: { text: '`' } }
  )
  expect(view.result.current).toMatchObject({ heldReply: count, waitingFor: 'Claude' })
  const layoutRead = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const timer = vi.spyOn(window, 'setTimeout')
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  rowsRead = 0
  const tokens = ['``', '```', '```ts', '```ts\n', '```ts\na']
  tokens.forEach((text) => view.rerender({ text }))
  expect(view.result.current).toMatchObject({ heldReply: -1, waitingFor: null })
  expect(rowsRead / tokens.length).toBeLessThanOrEqual(12)
  expect(layoutRead).not.toHaveBeenCalled()
  expect(timer).not.toHaveBeenCalled()
  expect(frame).not.toHaveBeenCalled()
})
