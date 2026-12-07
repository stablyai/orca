// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { nativeChatBotUpdateLine } from './native-chat-bot-update-line'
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

it('stacks bare update kind icons with cutout masks via FoldedIconStack', () => {
  const itemMail: NativeChatMessage = {
    id: 'im1',
    role: 'user',
    source: 'transcript',
    timestamp: 2,
    blocks: [{ type: 'text', text: 'Billing CSV export moved' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'orca:items', terminalHandle: null, orcaSessionId: null },
          name: 'Orca'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'relay',
        dispatchId: null,
        messages: [{ messageId: 'm1', runId: 'r1', from: 'orca:items' }]
      }
    }
  }
  const automation: NativeChatMessage = {
    id: 'a1',
    role: 'system',
    source: 'transcript',
    timestamp: 3,
    blocks: [],
    automationSaved: {
      change: 'created',
      automation: {
        id: 'auto-1',
        name: 'Nightly check',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: 'FREQ=DAILY',
        workspaceId: null
      }
    }
  }
  const toolAdded: NativeChatMessage = {
    id: 't1',
    role: 'system',
    source: 'transcript',
    timestamp: 4,
    blocks: [],
    toolAdded: {
      botId: 'b1',
      tool: { name: 'metrics-probe', detail: 'Queue lag', remote: false },
      addedAt: 4
    }
  }
  const memoryUpdated: NativeChatMessage = {
    id: 'mem1',
    role: 'system',
    source: 'transcript',
    timestamp: 5,
    blocks: [
      {
        type: 'text',
        text: 'Memory updated',
        presentation: 'bot-memory-updated',
        botMemoryUpdated: {
          botId: 'b1',
          added: ['Retry cap is 60s'],
          removed: [],
          topics: [],
          otherChanges: 0
        }
      }
    ]
  }

  const sentRequest: NativeChatMessage = {
    id: 'req1',
    role: 'system',
    source: 'transcript',
    timestamp: 6,
    blocks: [
      {
        type: 'text',
        text: 'Handed to Search',
        botRequest: {
          toBotId: 'b2',
          toBotName: 'Search',
          purpose: 'handoff',
          subject: 'PR 892: review fixes',
          messageId: 'msg-sent'
        }
      }
    ]
  }
  const sentSessionRequest: NativeChatMessage = {
    id: 'sreq1',
    role: 'system',
    source: 'transcript',
    timestamp: 7,
    blocks: [
      {
        type: 'text',
        text: 'Handed to Audit · Check logs',
        sentSessionRequest: {
          purpose: 'handoff',
          recipient: 'Audit',
          subject: 'Check logs'
        }
      }
    ]
  }
  const importDone: NativeChatMessage = {
    id: 'imp1',
    role: 'system',
    source: 'transcript',
    timestamp: 8,
    blocks: [
      {
        type: 'text',
        text: 'Imported',
        botImportDone: {
          app: 'OpenClaw',
          name: 'Relay',
          botId: 'b1',
          created: [],
          stayed: [],
          paused: 0
        }
      }
    ]
  }

  const cases: [NativeChatMessage, string, boolean, string?][] = [
    [mail('m2'), 'agent', true],
    [itemMail, 'item', false],
    [automation, 'automation', false],
    [toolAdded, 'tool', false],
    [memoryUpdated, 'memory', false],
    [sentRequest, 'request', false, 'Handed to Search · PR 892: review fixes'],
    [sentSessionRequest, 'request', false, 'Handed to Audit · Check logs'],
    [importDone, 'item', false, 'Import finished']
  ]

  // Same-kind fold renders a single bare icon with no cutout mask; width fits one slot.
  for (const [sample, expectedKind, expectsAgentMark, expectedLine] of cases) {
    const view = renderFold([sample, { ...sample, id: `${sample.id}-b` }])
    const stack = view.container.querySelector('[data-native-chat-bot-fold-marks]')
    expect(stack instanceof HTMLElement ? stack.style.width : '').toBe('calc(4.5 * var(--spacing))')
    const marks = [...view.container.querySelectorAll('[data-native-chat-bot-fold-mark]')]
    expect(marks.map((node) => node.getAttribute('data-native-chat-bot-fold-mark'))).toEqual([
      expectedKind
    ])
    const slot = marks[0]!
    expect(slot.className).not.toContain('bg-')
    expect(slot instanceof HTMLElement ? slot.style.maskImage : '').toBe('')
    expect(Boolean(slot.querySelector('[data-mark]'))).toBe(expectsAgentMark)
    if (!expectsAgentMark) {
      expect(slot.querySelector('svg')).not.toBeNull()
    }
    if (expectedLine) {
      expect(view.container.querySelector('[data-native-chat-bot-fold-line]')?.textContent).toBe(
        expectedLine
      )
    }
    view.unmount()
  }

  // Stacks up to 3 most recent distinct kinds via FoldedIconStack with overlapCutoutMask, newest on top.
  const mixed = renderFold([memoryUpdated, toolAdded, automation, sentRequest])
  const mixedStack = mixed.container.querySelector('[data-native-chat-bot-fold-marks]')
  expect(mixedStack instanceof HTMLElement ? mixedStack.style.width : '').toBe(
    'calc(11 * var(--spacing))'
  )
  const stacked = [...mixed.container.querySelectorAll('[data-native-chat-bot-fold-mark]')]
  expect(stacked.map((node) => node.getAttribute('data-native-chat-bot-fold-mark'))).toEqual([
    'tool',
    'automation',
    'request'
  ])
  // Earlier icons get radial-gradient cutouts for the marks above them; newest has no cutout.
  expect(stacked[0] instanceof HTMLElement ? stacked[0].style.maskImage : '').toContain(
    'radial-gradient('
  )
  expect(stacked[1] instanceof HTMLElement ? stacked[1].style.maskImage : '').toContain(
    'radial-gradient('
  )
  expect(stacked[2] instanceof HTMLElement ? stacked[2].style.maskImage : '').toBe('')
  expect(mixed.container.querySelector('[data-testid="folded-mail-icon-overflow"]')).toBeNull()
  mixed.unmount()

  // Repeated older kinds deduplicate in favor of the newest occurrence.
  const deduped = renderFold([
    sentRequest,
    automation,
    mail('m-mid'),
    { ...sentRequest, id: 'req2' }
  ])
  expect(
    [...deduped.container.querySelectorAll('[data-native-chat-bot-fold-mark]')].map((node) =>
      node.getAttribute('data-native-chat-bot-fold-mark')
    )
  ).toEqual(['automation', 'agent', 'request'])
  deduped.unmount()

  // Keeps calmed marks frozen with count/newest even when an earlier message object is replaced.
  vi.useFakeTimers()
  const calmed = renderFold([mail('c1'), mail('c2')])
  calmed.update([
    mail('c1'),
    { ...mail('c2'), blocks: [{ type: 'text', text: 'Replaced' }] },
    toolAdded
  ])
  act(() => vi.advanceTimersByTime(500))
  expect(
    [...calmed.container.querySelectorAll('[data-native-chat-bot-fold-mark]')].map((node) =>
      node.getAttribute('data-native-chat-bot-fold-mark')
    )
  ).toEqual(['agent'])
  act(() => vi.advanceTimersByTime(1000))
  expect(
    [...calmed.container.querySelectorAll('[data-native-chat-bot-fold-mark]')].map((node) =>
      node.getAttribute('data-native-chat-bot-fold-mark')
    )
  ).toEqual(['agent', 'tool'])
  calmed.unmount()

  // Translates request headings via t for both botRequest and sentSessionRequest.
  const germanT = (key: string, fallback: string) =>
    key === 'components.native-chat.botRequest.handedTo'
      ? 'Übergeben an'
      : key === 'components.native-chat.botRequest.asked'
        ? 'Gefragt'
        : fallback
  expect(nativeChatBotUpdateLine(sentRequest, germanT).line).toBe(
    'Übergeben an Search · PR 892: review fixes'
  )
  expect(nativeChatBotUpdateLine(sentSessionRequest, germanT).line).toBe(
    'Übergeben an Audit · Check logs'
  )
})
