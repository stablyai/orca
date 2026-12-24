// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createContext, Fragment, useContext, useRef } from 'react'
import type { ReactNode } from 'react'
import { afterEach, expect, vi, type Mock } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AgentSessionHistoryResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import { useStructuredAgentSessionHistoryWindow } from '../../session/structured/read/use-structured-agent-session-history-window'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  targetBotItemQuestion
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
export const tab = { tabId: 'tab', worktreeId: 'folder:home', conversation: 'chat' }
type History = ReturnType<typeof useStructuredAgentSessionHistoryWindow>
const SessionHistory = createContext<History | null>(null)

export function mount(includeQuestionElement: boolean, readCurrent?: boolean) {
  const root = document.createElement('div')
  root.innerHTML = `<div data-native-chat-window><div data-index="0">${includeQuestionElement ? '<span data-bot-needs-you-item="item" data-bot-needs-you-question="question"></span>' : ''}</div></div>`
  const row = root.querySelector('[data-index]')
  if (!row) {
    throw new Error('Synthetic row missing')
  }
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 100))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 100, 60))
  const align: Mock<(element: HTMLElement, edge?: 'start' | 'end', inset?: number) => void> =
    vi.fn()
  const loadEarlier: Mock<() => Promise<NativeChatOlderPageResult>> = vi.fn(async () => 'exhausted')
  function useHarness({
    questionPresent,
    transcriptKey,
    readCurrent,
    readPhase = 'ready',
    visible: shown = true,
    sheet = false
  }: {
    questionPresent: boolean
    transcriptKey?: string
    readCurrent?: boolean
    readPhase?: 'loading' | 'ready'
    visible?: boolean
    /** A subagent's sheet covers the conversation, which pauses under it. */
    sheet?: boolean
  }) {
    const visible = shown && !sheet
    const scrollRef = useRef<HTMLDivElement>(root)
    const history = useContext(SessionHistory)
    if (!history) {
      throw new Error('Missing session history')
    }
    const showingHistory = history.state !== null
    const slots = showingHistory ? historySlots : questionPresent ? questionSlots : none
    const conversation = showingHistory ? [older] : questionPresent ? [question] : []
    const key = transcriptKey ?? 'chat'
    const request = useNativeChatNavigationRequest(slots, key, visible)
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
      transcriptKey: key,
      session: {
        sessionId: 'chat',
        readPhase,
        readCurrent,
        returnToLive: showingHistory ? history.returnToLive : undefined,
        beginQuestionLive: showingHistory ? history.beginQuestionLive : undefined,
        olderHistoryGeneration: showingHistory ? -history.generation : 0
      },
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      isVisible: visible,
      loadEarlier,
      holdHistory: noop,
      releaseHistory: noop,
      scrollRef,
      scrollMessageToTop: align,
      readerLeavesEnd: noop,
      readerAtEnd: () => false,
      scrollToBottom: noop
    })
    const sheetRef = useRef<HTMLDivElement>(null)
    useNativeChatNavigation({
      request: useNativeChatNavigationRequest(none, 'chat:agent', sheet),
      rail: { items: [], onActivate: noop },
      slots: none,
      waitingSlots: none,
      conversation,
      subagentRows: new Map(),
      roster: undefined,
      journalItems: undefined,
      subagentId: 'agent',
      transcriptKey: 'chat:agent',
      session: { sessionId: 'chat', readPhase, readCurrent },
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'folder:home',
      isVisible: sheet,
      loadEarlier: async () => 'exhausted',
      holdHistory: noop,
      releaseHistory: noop,
      scrollRef: sheetRef,
      scrollMessageToTop: noop,
      readerLeavesEnd: noop,
      readerAtEnd: () => true,
      scrollToBottom: noop
    })
    return { history, request, navigation }
  }
  const instance = { key: 0 }
  // The session outlives its view, so a remount replaces only what is inside.
  function SessionWrapper({ children }: { children: ReactNode }) {
    const history = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 'chat', 'epoch')
    return (
      <SessionHistory value={history}>
        <NativeChatViewTabContext value={tab}>
          <Fragment key={instance.key}>{children}</Fragment>
        </NativeChatViewTabContext>
      </SessionHistory>
    )
  }
  const view = renderHook<ReturnType<typeof useHarness>, Parameters<typeof useHarness>[0]>(
    useHarness,
    {
      initialProps: { questionPresent: readCurrent !== false, readCurrent },
      wrapper: SessionWrapper
    }
  )
  const remount = (props: Parameters<typeof useHarness>[0]): void => {
    instance.key++
    view.rerender(props)
  }
  return { ...view, remount, align, loadEarlier, root }
}

export async function begin(chat: ReturnType<typeof mount>) {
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
      tabId: 'tab',
      itemUid: 'item',
      questionId: 'question'
    })
  })
  return before
}
