// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import { nativeChatSlotKey } from './native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { useNativeChatTranscriptWindow } from '../../viewport/virtualization/use-native-chat-transcript-window'
import type { NativeChatTranscriptWindow } from '../../viewport/virtualization/native-chat-transcript-window-types'

const VIEWPORT_PX = 400
const ITEM = { uid: 'item-41', number: 41, title: 'Fix login redirect' }

let clock = 0
const prose = (id: string, role: 'user' | 'assistant'): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text: `${id}: ${'word '.repeat(60)}` }]
})

const mail = (id: string, sender = 'Quill'): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [{ type: 'text', text: `${sender} update ${id}` }],
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: `term_${id}`, terminalHandle: `term_${id}`, orcaSessionId: null },
        name: sender,
        relation: 'worker'
      }
    ],
    orchestration: null
  }
})

const ask = (id: string, questionId: string): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: [],
  botItemNote: {
    noteId: id,
    by: 'bot',
    entries: [
      {
        ...ITEM,
        status: 'working',
        event: 'commented',
        text: 'Preserve query params on OAuth return?',
        question: { id: questionId, text: 'Preserve query params on OAuth return?' }
      },
      { ...ITEM, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
    ]
  }
})

function buildInput(
  messages: readonly NativeChatMessage[],
  resolvedAskMessageIds?: ReadonlySet<string>
): Omit<NativeChatTranscriptSlotsInput, 'messages'> {
  return {
    turnKeys: messages.map((message) => message.id),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    workers: [],
    botAnswers: true,
    botChat: true,
    resolvedAskMessageIds
  }
}

function makeScroller(totalSize: () => number): HTMLDivElement {
  const scroller = document.createElement('div')
  let top = 0
  const max = (): number => Math.max(0, totalSize() - VIEWPORT_PX)
  Object.defineProperties(scroller, {
    clientHeight: { get: () => VIEWPORT_PX },
    offsetHeight: { get: () => VIEWPORT_PX },
    offsetWidth: { get: () => 640 },
    scrollHeight: { get: () => Math.max(totalSize(), VIEWPORT_PX) },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, max()))
      }
    },
    scrollTo: {
      value: (options: ScrollToOptions) => {
        const previous = top
        scroller.scrollTop = options.top ?? top
        if (top !== previous) {
          scroller.dispatchEvent(new Event('scroll'))
        }
      }
    }
  })
  return scroller
}

function mountWindow(initialSlots: readonly NativeChatTranscriptSlot[]) {
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback)
    return frames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const runFrames = (): void => {
    for (let i = 0; i < 20 && frames.length > 0; i += 1) {
      act(() => {
        for (const frame of frames.splice(0)) {
          frame(0)
        }
      })
    }
  }
  const view: { current: NativeChatTranscriptWindow | null } = { current: null }
  const scroller = makeScroller(() => view.current?.totalSize ?? 0)
  function Harness({ slots }: { slots: readonly NativeChatTranscriptSlot[] }) {
    const scrollRef = useRef<HTMLDivElement | null>(scroller)
    view.current = useNativeChatTranscriptWindow({
      scrollRef,
      slots,
      isVisible: true,
      revealIndex: -1,
      transcriptKey: 'bot-home'
    })
    return null
  }
  const { rerender } = render(<Harness slots={initialSlots} />)
  runFrames()
  const show = (slots: readonly NativeChatTranscriptSlot[]): void => {
    rerender(<Harness slots={slots} />)
    runFrames()
  }
  const rowInView = (key: string): number | undefined => {
    const top = view.current?.virtualItems.find((item) => item.key === key)?.start
    return top === undefined ? undefined : top - scroller.scrollTop
  }
  const slotStart = (key: string): number | undefined =>
    view.current?.virtualItems.find((item) => item.key === key)?.start
  return { scroller, view, show, rowInView, slotStart, runFrames }
}

describe('resolved ask re-folding scroll stability', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps the reader viewport anchored when an ask above the viewport resolves and re-folds', () => {
    const transcript = createNativeChatStreamedTranscript()
    const messages: NativeChatMessage[] = [
      ...Array.from({ length: 12 }, (_, i) =>
        prose(`before-${i}`, i % 2 === 0 ? 'user' : 'assistant')
      ),
      mail('u-1'),
      mail('u-2'),
      ask('ask-1', 'e4'),
      mail('u-3'),
      mail('u-4'),
      ...Array.from({ length: 24 }, (_, i) =>
        prose(`after-${i}`, i % 2 === 0 ? 'user' : 'assistant')
      )
    ]
    const beforeSlots = transcript(buildInput(messages), messages, messages).slots
    const win = mountWindow(beforeSlots)

    // Scroll mid-transcript, below the ask/update cluster.
    act(() => {
      win.scroller.scrollTo({ top: 1800 })
    })
    win.runFrames()
    const anchorItem = win.view.current?.virtualItems.find(
      (item) => item.start >= win.scroller.scrollTop && String(item.key).includes('after-')
    )
    expect(anchorItem).toBeDefined()
    const anchorKey = String(anchorItem!.key)
    const offsetBefore = win.rowInView(anchorKey)
    expect(offsetBefore).toBeDefined()

    // Live item read lands: ask-1 is resolved and merges [u-1, u-2, ask-1, u-3, u-4] into one fold.
    const afterSlots = transcript(
      buildInput(messages, new Set(['ask-1'])),
      messages,
      messages
    ).slots
    expect(afterSlots.length).toBeLessThan(beforeSlots.length)
    win.show(afterSlots)

    expect(win.rowInView(anchorKey)).toBe(offsetBefore)
  })

  it('keeps the next surviving row steady when the ask at the top of the viewport re-folds', () => {
    const transcript = createNativeChatStreamedTranscript()
    const messages: NativeChatMessage[] = [
      ...Array.from({ length: 12 }, (_, i) =>
        prose(`before-${i}`, i % 2 === 0 ? 'user' : 'assistant')
      ),
      mail('u-1'),
      mail('u-2'),
      ask('ask-1', 'e4'),
      mail('u-3'),
      mail('u-4'),
      ...Array.from({ length: 24 }, (_, i) =>
        prose(`after-${i}`, i % 2 === 0 ? 'user' : 'assistant')
      )
    ]
    const beforeSlots = transcript(buildInput(messages), messages, messages).slots
    const askSlot = beforeSlots.find(
      (slot) => slot.kind === 'message' && slot.message.id === 'ask-1'
    )!
    const survivorSlot = beforeSlots.find(
      (slot) => slot.kind === 'message' && slot.message.id === 'after-0'
    )!
    const askKey = nativeChatSlotKey(askSlot)
    const survivorKey = nativeChatSlotKey(survivorSlot)

    const win = mountWindow(beforeSlots)
    // Scroll down until ask-1 is mounted, then park right on ask-1.
    const roughAskStart = beforeSlots
      .slice(0, beforeSlots.indexOf(askSlot))
      .reduce((sum, slot) => sum + slot.estimatedHeight + 16, 0)
    act(() => {
      win.scroller.scrollTo({ top: roughAskStart })
    })
    win.runFrames()
    const exactAskStart = win.slotStart(askKey)
    expect(exactAskStart).toBeDefined()
    act(() => {
      win.scroller.scrollTo({ top: exactAskStart! + 4 })
    })
    win.runFrames()
    const survivorOffsetBefore = win.rowInView(survivorKey)
    expect(survivorOffsetBefore).toBeDefined()

    const afterSlots = transcript(
      buildInput(messages, new Set(['ask-1'])),
      messages,
      messages
    ).slots
    win.show(afterSlots)

    expect(win.rowInView(survivorKey)).toBe(survivorOffsetBefore)
  })
})
