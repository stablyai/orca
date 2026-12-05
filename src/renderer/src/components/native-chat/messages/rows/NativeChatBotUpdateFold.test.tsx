// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'
import { useNativeChatCalmFoldHead } from './use-native-chat-calm-fold-head'

vi.mock('./NativeChatAgentMessageCard', () => ({
  NativeChatAgentMessageMark: () => <span data-mark="" />
}))

afterEach(cleanup)
beforeEach(() => vi.useRealTimers())

const mail = (id: string, sender = 'Quill'): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: `Update ${id}` }],
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: `term_${id}`, terminalHandle: null, orcaSessionId: null },
        name: sender
      }
    ],
    orchestration: null
  }
})

const runOf = (count: number) => Array.from({ length: count }, (_, index) => mail(`m${index}`))

let readerLeft = vi.fn()
const SCROLL = {
  canAdjustToolRunScroll: () => false,
  adjustToolRunScroll: () => {},
  readerLeavesEnd: () => readerLeft()
}

function renderFold(updates: readonly NativeChatMessage[], readerLeavesEnd = vi.fn()) {
  readerLeft = readerLeavesEnd
  const view = (next: readonly NativeChatMessage[]) => (
    <NativeChatTranscriptScrollContext.Provider value={SCROLL}>
      <NativeChatBotUpdateFold
        updates={next}
        renderUpdate={(message) => <span data-child={message.id}>{message.id}</span>}
      />
    </NativeChatTranscriptScrollContext.Provider>
  )
  const result = render(view(updates))
  return { ...result, update: (next: readonly NativeChatMessage[]) => result.rerender(view(next)) }
}

it('draws one line: the count and the newest sender and line', () => {
  const { container } = renderFold([mail('m1'), mail('m2', 'Harbor')])
  expect(container.querySelector('[data-native-chat-bot-fold-count]')?.textContent).toBe(
    '2 updates'
  )
  expect(container.querySelector('[data-native-chat-bot-fold-line]')?.textContent).toBe(
    'Harbor: Update m2'
  )
  expect(container.querySelector('[data-native-chat-bot-fold-children]')).toBeNull()
})

it('opens in place on a rail, stops following the end, and stays open as updates arrive', () => {
  const leaves = vi.fn()
  const { container, getByRole, update } = renderFold(runOf(3), leaves)
  fireEvent.click(getByRole('button', { expanded: false }))
  expect(leaves).toHaveBeenCalledTimes(1)
  const children = () =>
    [...container.querySelectorAll('[data-child]')].map((node) => node.getAttribute('data-child'))
  expect(children()).toEqual(['m0', 'm1', 'm2'])
  update(runOf(5))
  expect(children()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4'])
  fireEvent.click(getByRole('button', { expanded: true }))
  expect(children()).toEqual([])
})

it('changes at most once every 1.5s during a burst, landing on the newest', () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  const newest = new Map<number, NativeChatMessage>()
  const at = (count: number) =>
    newest.get(count) ?? newest.set(count, mail(`m${count}`)).get(count)!
  const { result, rerender } = renderHook(
    ({ count }) => useNativeChatCalmFoldHead(count, at(count)),
    { initialProps: { count: 2 } }
  )
  // The first visible head owns a full calm window.
  rerender({ count: 3 })
  act(() => vi.advanceTimersByTime(0))
  expect(result.current.count).toBe(2)
  // Three more within the calm window wait, and only the newest lands.
  for (const count of [4, 5, 6]) {
    act(() => vi.advanceTimersByTime(200))
    rerender({ count })
    expect(result.current.count).toBe(2)
  }
  act(() => vi.advanceTimersByTime(900))
  expect(result.current.count).toBe(6)
  expect(result.current.newest.id).toBe('m6')
})

it('fades only, and not at all under reduced motion', () => {
  const { container } = renderFold(runOf(2))
  for (const part of ['count', 'line']) {
    const node = container.querySelector(`[data-native-chat-bot-fold-${part}]`)!
    expect(node.className).toContain('motion-reduce:animate-none')
    expect(node.className).not.toMatch(/slide-in|zoom-in|translate/)
  }
})

it('shows the latest same-ID edit at the existing calm deadline', () => {
  vi.useFakeTimers()
  const first = mail('first')
  const original = mail('edited')
  const { container, update } = renderFold([first, original])
  const preview = () => container.querySelector('[data-native-chat-bot-fold-line]')?.textContent
  update([first, { ...original, blocks: [{ type: 'text', text: 'First edit' }] }])
  act(() => vi.advanceTimersByTime(1000))
  update([first, { ...original, blocks: [{ type: 'text', text: 'Latest edit' }] }])
  act(() => vi.advanceTimersByTime(499))
  expect(preview()).toBe('Quill: Update edited')
  act(() => vi.advanceTimersByTime(1))
  expect(preview()).toBe('Quill: Latest edit')
})
