// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'
import { nativeChatBotFoldMarks } from './native-chat-bot-fold-marks'
import { useNativeChatCalmFoldHead } from './use-native-chat-calm-fold-head'

vi.mock('./NativeChatAgentMessageCard', () => ({
  NativeChatAgentMessageMark: () => <span data-mark="" />
}))

afterEach(cleanup)
beforeEach(() => vi.useRealTimers())

const mail = (
  id: string,
  sender = 'Quill',
  extra?: Partial<NonNullable<NativeChatMessage['from']>['senders'][number]>
): NativeChatMessage => ({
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
        name: sender,
        ...extra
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

it('dedupes stacked marks by drawn mark, caps at 3 newest on top with no overflow badge, and keeps a fixed-width slot', () => {
  const claude1 = mail('c1', 'Quill', { agent: 'claude' })
  const claude2 = mail('c2', 'Harbor', { agent: 'claude' })
  const codex = mail('cx', 'Audit', { agent: 'codex' })
  const antigravity = mail('ag', 'Review', { agent: 'antigravity' })
  const botA = mail('ba', 'Pip', { bot: true })
  const botB = mail('bb', 'Sora', { bot: true })

  // Two Claude workers dedupe to one Claude mark.
  expect(nativeChatBotFoldMarks([claude1, claude2]).map((entry) => entry.key)).toEqual([
    'agent:claude'
  ])
  // Distinct bots each keep their own mark.
  expect(nativeChatBotFoldMarks([botA, botB]).map((entry) => entry.key)).toEqual([
    'bot:named:Pip',
    'bot:named:Sora'
  ])
  // Four distinct marks keep only the 3 most recent, ordered oldest-to-newest so newest draws on top.
  expect(
    nativeChatBotFoldMarks([claude1, codex, antigravity, botA]).map((entry) => entry.key)
  ).toEqual(['agent:codex', 'agent:antigravity', 'bot:named:Pip'])

  // Rendered slot stays fixed width for both 1 mark and 3 stacked marks, with newest on top.
  const oneMark = renderFold([claude1, claude2])
  const oneSlot = oneMark.container.querySelector('[data-native-chat-bot-fold-marks]')!
  expect(oneSlot.className).toContain('w-[37px]')
  expect(oneMark.container.querySelectorAll('[data-native-chat-bot-fold-mark]')).toHaveLength(1)
  oneMark.unmount()

  const threeMarks = renderFold([claude1, codex, antigravity, botA])
  const threeSlot = threeMarks.container.querySelector('[data-native-chat-bot-fold-marks]')!
  expect(threeSlot.className).toContain('w-[37px]')
  const nodes = [
    ...threeMarks.container.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-mark]')
  ]
  expect(nodes.map((node) => node.dataset.nativeChatBotFoldMark)).toEqual([
    'agent:codex',
    'agent:antigravity',
    'bot:named:Pip'
  ])
  expect(nodes.map((node) => Number(node.style.zIndex))).toEqual([1, 2, 3])
  expect(threeSlot.textContent).not.toContain('+')
})
