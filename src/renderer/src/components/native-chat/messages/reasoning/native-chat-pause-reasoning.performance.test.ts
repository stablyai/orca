// @vitest-environment happy-dom
// Perf contract (#71605): a closed Thinking line holds the words of its pause's thoughts without joining
// them. It once joined every earlier thought again on each streamed update of the newest one.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { nativeChatPauseReasoning } from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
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
