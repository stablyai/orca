// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AgentSessionHistoryResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import { useStructuredAgentSessionHistoryWindow } from '../../session/structured/read/use-structured-agent-session-history-window'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

const callMock = vi.fn()
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callMock(...args)
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))
afterEach(() => {
  cleanup()
  cancelBotItemQuestionOpen()
  callMock.mockReset()
})

const page: AgentSessionHistoryResult = {
  ok: true,
  page: {
    sessionId: 'chat',
    epoch: 'epoch',
    direction: 'before',
    items: [
      {
        itemId: 'older',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'synthetic history' }]
        }
      }
    ],
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: { epoch: 'epoch', sequence: 1 },
      newest: { epoch: 'epoch', sequence: 1 },
      nextCursor: { epoch: 'epoch', sequence: 1 }
    },
    hasOlder: false,
    hasNewer: false
  }
}
const question: NativeChatMessage = {
  id: 'message',
  role: 'system',
  source: 'transcript',
  timestamp: null,
  blocks: [],
  botItemNote: {
    noteId: 'note',
    by: 'bot',
    entries: [
      {
        uid: 'item',
        number: 1,
        title: 'Item',
        status: 'needs_you',
        event: 'commented',
        text: 'Question?',
        question: { id: 'question', text: 'Question?' }
      }
    ]
  }
}
const older: NativeChatMessage = {
  id: 'older',
  role: 'user',
  source: 'transcript',
  timestamp: null,
  blocks: []
}
const common: Omit<NativeChatMessageSlot, 'message'> = {
  kind: 'message',
  turnKey: undefined,
  activeTurnIsWorking: false,
  trailingRun: false,
  receipt: undefined,
  status: undefined,
  folded: false,
  drawsMessage: true,
  turnFolds: false,
  turnDiff: undefined,
  estimatedHeight: 24
}
const historySlots: NativeChatTranscriptSlot[] = [{ ...common, message: older }]
const questionSlots: NativeChatTranscriptSlot[] = [
  {
    ...common,
    message: question,
    needsYou: [{ uid: 'item', questionId: 'question', question: 'Question?' }]
  }
]
const none: NativeChatTranscriptSlot[] = []
const noop = (): void => {}

function mount(includeQuestionElement: boolean) {
  const root = document.createElement('div')
  root.innerHTML = `<div data-native-chat-window><div data-index="0">${includeQuestionElement ? '<span data-bot-needs-you-item="item" data-bot-needs-you-question="question"></span>' : ''}</div></div>`
  const row = root.querySelector('[data-index]')
  if (!row) {
    throw new Error('Synthetic row missing')
  }
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 100))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 100, 60))
  const align = vi.fn()
  const loadEarlier = vi.fn(async (): Promise<NativeChatOlderPageResult> => 'exhausted')
  const view = renderHook(
    ({ questionPresent }: { questionPresent: boolean }) => {
      const scrollRef = useRef<HTMLDivElement>(root)
      const history = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 'chat', 'epoch')
      const showingHistory = history.state !== null
      const slots = showingHistory ? historySlots : questionPresent ? questionSlots : none
      const conversation = showingHistory ? [older] : questionPresent ? [question] : []
      const request = useNativeChatNavigationRequest(slots, 'chat', true)
      const navigation = useNativeChatNavigation({
        request,
        rail: { items: [], onActivate: noop },
        slots,
        waitingSlots: [],
        conversation,
        subagentRows: new Map(),
        roster: undefined,
        journalItems: undefined,
        subagentId: null,
        transcriptKey: 'chat',
        session: {
          sessionId: 'chat',
          readPhase: 'ready',
          returnToLive: showingHistory ? history.returnToLive : undefined,
          beginQuestionLive: showingHistory ? history.beginQuestionLive : undefined,
          olderHistoryGeneration: showingHistory ? -history.generation : 0
        },
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: 'folder:home',
        isVisible: true,
        loadEarlier,
        holdHistory: noop,
        releaseHistory: noop,
        scrollRef,
        scrollMessageToTop: align,
        readerLeavesEnd: noop,
        readerAtEnd: () => false,
        scrollToBottom: noop
      })
      return { history, request, navigation }
    },
    { initialProps: { questionPresent: true } }
  )
  return { ...view, align, loadEarlier }
}

async function begin(chat: ReturnType<typeof mount>) {
  callMock.mockResolvedValue(page)
  await act(async () => {
    expect(await chat.result.current.history.open(1)).toBe(true)
  })
  const before = chat.result.current.history.state
  act(() => {
    const requestId = beginBotItemQuestionOpen()
    targetBotItemQuestion({
      requestId,
      hostId: LOCAL_EXECUTION_HOST_ID,
      sessionId: 'chat',
      workspaceId: 'folder:home',
      itemUid: 'item',
      questionId: 'question'
    })
  })
  return before
}

it('restores the historical slice and anchor if a discovered question disappears before landing', async () => {
  const chat = mount(false)
  const before = await begin(chat)
  await waitFor(() =>
    expect(chat.result.current.request.railJump?.botQuestion?.questionId).toBe('question')
  )
  chat.rerender({ questionPresent: false })
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBe(before)
  await waitFor(() => expect(chat.align).toHaveBeenCalledWith(expect.any(HTMLElement), 'start', 20))
})

it('keeps live history after a real question landing', async () => {
  const chat = mount(true)
  await begin(chat)
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.result.current.history.state).toBeNull()
  expect(chat.align).toHaveBeenCalled()
})
