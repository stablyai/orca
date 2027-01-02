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

/** One tool call of a turn, with the id its provider gave it. */
const call = (n: number, turn: string, callId: string): AgentJournalRenderItem => ({
  itemId: `tool-${n}`,
  revision: 1,
  sequence: n,
  observedAt: n,
  turnScope: { kind: 'turn', turnItemId: turn },
  body: {
    kind: 'tool-call',
    name: 'Read',
    input: { file_path: `${n}.md` },
    callId,
    state: 'completed'
  }
})

const prompt = (n: number): AgentJournalRenderItem => ({
  itemId: `prompt-${n}`,
  revision: 1,
  sequence: n,
  observedAt: n,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Again' }] }
})

async function openLink(itemId: string, journalItems: AgentJournalRenderItem[], drawn = true) {
  const { messages } = desktopStructuredTranscript.transcript(journalItems)
  const { conversation } = createNativeChatMessageListProjection()(messages, {
    items: journalItems,
    submissions: []
  })
  const slots = drawn ? slotsOf(conversation) : []
  const scrollRef = { current: document.createElement('div') }
  const loadEarlier = async () => 'exhausted' as const
  const view = renderHook(() => {
    const request = useNativeChatNavigationRequest(slots, 'transcript', true)
    useNativeChatNavigation({
      ...CHAT,
      request,
      slots,
      conversation: drawn ? conversation : [],
      journalItems,
      loadEarlier,
      scrollRef
    })
    return request.railJump?.messageId
  })
  const told = vi.fn()
  await act(async () => targetBotLinkItemAndTell('chat', itemId, told))
  const row = view.result.current
  view.unmount()
  return { row, told: told.mock.calls.flat() }
}

// A tool call that is in the chat was reported gone: the row before it draws it.
it('goes to the row that holds a linked tool call, also when a later turn reuses its id', async () => {
  const items = [
    call(1, 'turn-1', 'call_0'),
    call(2, 'turn-1', 'call_1'),
    prompt(3),
    call(4, 'turn-2', 'call_0'),
    call(5, 'turn-2', 'call_1')
  ]
  expect(await openLink('tool-2', items)).toEqual({ row: 'tool-1', told: [] })
  expect(await openLink('tool-5', items)).toEqual({ row: 'tool-4', told: [] })
  // Imported history saves several turns in one batch, where only the index tells them apart.
  const batch = items.map((item, sequenceIndex) => ({ ...item, sequence: 1, sequenceIndex }))
  expect(await openLink('tool-2', batch)).toEqual({ row: 'tool-1', told: [] })
  expect(await openLink('tool-5', batch)).toEqual({ row: 'tool-4', told: [] })
})

it('never reports a loaded item gone because this view draws no row for it', async () => {
  const items = [call(1, 'turn-1', 'call_0')]
  expect((await openLink('tool-1', items, false)).told).toEqual(['unknown'])
  expect((await openLink('tool-9', items, false)).told).toEqual(['not_found'])
})
