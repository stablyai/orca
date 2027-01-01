// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import { targetBotLinkItemAndTell } from '@/lib/agent-session/open/bot-link-item-outcome'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { desktopStructuredTranscript } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import { createNativeChatMessageListProjection } from '../../conversation/projection/native-chat-message-list-projection'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  buildNativeChatTranscriptSlots,
  type NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

const NOOP = (): void => {}

const CHAT = {
  rail: { items: [], onActivate: NOOP },
  waitingSlots: [],
  subagentRows: new Map(),
  roster: undefined,
  subagentId: null,
  transcriptKey: 'transcript',
  session: { sessionId: 'chat', readPhase: 'ready', readCurrent: true },
  catchUp: null,
  isVisible: true,
  holdHistory: NOOP,
  releaseHistory: NOOP,
  scrollMessageToTop: NOOP,
  readerLeavesEnd: NOOP,
  readerAtEnd: () => true,
  scrollToBottom: NOOP
} as const

const slotsOf = (messages: readonly NativeChatMessage[]): readonly NativeChatTranscriptSlot[] =>
  buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'turn'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    expandedTurnKeys: new Set(['turn']),
    turnDiffs: new Map(),
    isWorking: false,
    lifecycleWorking: false
  })

afterEach(() => {
  cleanup()
  useBotLinkItemTarget.setState({ target: null, prompt: null })
})

// `workspace.open` told plugins `not_found` for a message that is in the chat (#75139).
it('opens the closed turn that hides a linked message instead of reporting it gone', async () => {
  const message: NativeChatMessage = {
    id: 'folded',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Decided.' }],
    timestamp: 1,
    source: 'transcript'
  }
  const shown = slotsOf([message])
  const loadEarlier = vi.fn(async () => 'exhausted' as const)
  const scrollRef = { current: document.createElement('div') }
  const folded: readonly NativeChatTranscriptSlot[] = []
  let open: () => void = NOOP
  const view = renderHook(
    ({ slots }: { slots: readonly NativeChatTranscriptSlot[] }) => {
      const request = useNativeChatNavigationRequest(slots, 'transcript', true)
      useNativeChatNavigation({
        ...CHAT,
        request,
        slots,
        conversation: [message],
        journalItems: [],
        loadEarlier,
        scrollRef,
        expandFoldedItem: () => {
          if (slots.length > 0) {
            return false
          }
          open()
          return true
        }
      })
      return request.railJump?.messageId
    },
    { initialProps: { slots: folded } }
  )
  open = () => view.rerender({ slots: shown })
  const told = vi.fn()
  await act(async () => targetBotLinkItemAndTell('chat', 'folded', told))
  expect(told).not.toHaveBeenCalledWith('not_found')
  expect(view.result.current).toBe('folded')
  expect(loadEarlier).not.toHaveBeenCalled()
})

// It answered `not_found` for a tool call that is in the chat: it is drawn by the row before it.
it('goes to the row that holds a linked tool call instead of reporting it gone', async () => {
  const call = (n: number): AgentJournalRenderItem => ({
    itemId: `tool-${n}`,
    revision: 1,
    sequence: n,
    observedAt: n,
    body: {
      kind: 'tool-call',
      name: 'Read',
      input: { file_path: `${n}.md` },
      callId: `call-${n}`,
      state: 'completed'
    }
  })
  const journalItems = [call(1), call(2), call(3)]
  const { messages } = desktopStructuredTranscript.transcript(journalItems)
  const { conversation } = createNativeChatMessageListProjection()(messages, {
    items: journalItems,
    submissions: []
  })
  expect(conversation.map(({ id }) => id)).toEqual(['tool-1'])
  const loadEarlier = vi.fn(async () => 'exhausted' as const)
  const slots = slotsOf(conversation)
  const scrollRef = { current: document.createElement('div') }
  const view = renderHook(() => {
    const request = useNativeChatNavigationRequest(slots, 'transcript', true)
    useNativeChatNavigation({
      ...CHAT,
      request,
      slots,
      conversation,
      journalItems,
      loadEarlier,
      scrollRef
    })
    return request.railJump?.messageId
  })
  const told = vi.fn()
  await act(async () => targetBotLinkItemAndTell('chat', 'tool-2', told))
  expect(told).not.toHaveBeenCalledWith('not_found')
  expect(view.result.current).toBe('tool-1')
  expect(loadEarlier).not.toHaveBeenCalled()
})
