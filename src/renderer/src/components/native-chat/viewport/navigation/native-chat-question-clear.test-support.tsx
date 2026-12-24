// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, vi, type Mock } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { useStructuredAgentSessionTranscript } from '../../session/structured/use-structured-agent-session-transcript'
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
  vi.useRealTimers()
})
export const old: AgentJournalRenderItem = {
  itemId: 'old',
  sequence: 1,
  revision: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'old' }] }
}
export const clear: AgentJournalRenderItem = {
  itemId: 'clear',
  sequence: 2,
  revision: 1,
  observedAt: 2,
  body: {
    kind: 'status',
    text: 'clear',
    contextClear: { operationId: 'clear', afterFence: 1, clearedAt: 2 }
  }
}
export const question: AgentJournalRenderItem = {
  itemId: 'q',
  sequence: 3,
  revision: 1,
  observedAt: 3,
  body: {
    kind: 'bot-item-note',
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
const page: AgentSessionHistoryResult = {
  ok: true,
  page: {
    sessionId: 'chat',
    epoch: 'epoch',
    direction: 'before',
    items: [old],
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
const noop = (): void => {}

export function mount(joined = false) {
  vi.useFakeTimers()
  callMock.mockResolvedValue(page)
  const root = document.createElement('div')
  root.innerHTML = '<div data-native-chat-window><div data-index="0"></div></div>'
  const row = root.querySelector('[data-index]')
  if (!row) {
    throw new Error('row missing')
  }
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 100))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 100, 60))
  const never = Promise.withResolvers<'applied'>()
  const next = Promise.withResolvers<'applied' | 'exhausted'>()
  const reads: { requestId: number | undefined; source: 'old' | 'new' }[] = []
  const loadEarlier = () => {
    const source = reads.length === 0 || (joined && reads.length === 1) ? 'old' : 'new'
    reads.push({ requestId: useBotItemQuestionChatTarget.getState().target?.requestId, source })
    return source === 'old' ? never.promise : next.promise
  }
  const align: Mock<() => void> = vi.fn()
  const chat = renderHook(
    ({ items }: { items: AgentJournalRenderItem[] }) => {
      const scrollRef = useRef<HTMLDivElement>(root)
      const transcript = useStructuredAgentSessionTranscript({
        target: { kind: 'local' },
        sessionId: 'chat',
        epoch: 'epoch',
        agentName: 'Bot',
        live: {
          chat: { queuedMessages: null, queuePause: null, submissions: [], journalItems: items },
          sends: [],
          held: [],
          isWorking: false,
          hasOlder: true,
          loadingOlder: false,
          olderHistoryGeneration: 0,
          loadOlder: loadEarlier
        }
      })
      const messages = transcript.messages
      const slots = buildNativeChatTranscriptSlots({
        messages,
        turnKeys: messages.map(() => undefined),
        liveTurnKey: undefined,
        receipts: new Map(),
        turnStatuses: { active: null, completedByTurn: {} },
        turnDiffs: new Map(),
        expandedTurnKeys: new Set(),
        isWorking: false,
        lifecycleWorking: false,
        botChat: true
      })
      const key = `agent:chat::${transcript.contextClear.conversationKey}`
      const request = useNativeChatNavigationRequest(slots, key, true)
      const navigation = useNativeChatNavigation({
        request,
        rail: { items: [], onActivate: noop },
        slots,
        waitingSlots: [],
        conversation: messages,
        subagentRows: new Map(),
        roster: undefined,
        journalItems: transcript.transcriptItems,
        subagentId: null,
        transcriptKey: key,
        session: {
          sessionId: 'chat',
          readPhase: 'ready',
          returnToLive: transcript.historyWindow.shown
            ? transcript.historyWindow.returnToLive
            : undefined,
          beginQuestionLive: transcript.historyWindow.shown
            ? transcript.historyWindow.beginQuestionLive
            : undefined,
          olderHistoryGeneration: transcript.paging.olderHistoryGeneration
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
      return { transcript, request, navigation }
    },
    { initialProps: { items: [old] } }
  )
  return { chat, root, align, never, next, reads }
}

export function startQuestion() {
  const requestId = beginBotItemQuestionOpen()
  targetBotItemQuestion({
    requestId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceId: 'folder:home',
    sessionId: 'chat',
    itemUid: 'item',
    questionId: 'question'
  })
  return requestId
}
