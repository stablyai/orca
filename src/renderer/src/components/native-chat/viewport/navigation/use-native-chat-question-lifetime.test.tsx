// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))
const noop = (): void => {}
afterEach(cancelBotItemQuestionOpen)

const questionMessage: NativeChatMessage = {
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
const questionSlots: NativeChatTranscriptSlot[] = [
  {
    kind: 'message',
    message: questionMessage,
    turnKey: undefined,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    estimatedHeight: 24,
    needsYou: [{ uid: 'item', questionId: 'question', question: 'Question?' }]
  }
]

function startQuestion() {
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

function mountPendingQuestion(loaded = false, superseded = false) {
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  const nextPage = Promise.withResolvers<NativeChatOlderPageResult>()
  const loadEarlier = vi
    .fn((): Promise<NativeChatOlderPageResult> =>
      superseded ? Promise.resolve('superseded') : nextPage.promise
    )
    .mockImplementationOnce(() => (superseded ? Promise.resolve('superseded') : page.promise))
  const releaseHistory = vi.fn()
  const finishQuestion = vi.fn()
  const beginQuestionRetention = () => finishQuestion
  const view = renderHook(
    ({ visible, transcript }: { visible: boolean; transcript: string }) => {
      const scrollRef = useRef<HTMLDivElement>(null)
      const slots = loaded ? questionSlots : []
      const request = useNativeChatNavigationRequest(slots, transcript, visible)
      const navigation = useNativeChatNavigation({
        request,
        rail: { items: [], onActivate: noop },
        slots,
        waitingSlots: [],
        conversation: loaded ? [questionMessage] : [],
        subagentRows: new Map(),
        roster: undefined,
        journalItems: undefined,
        subagentId: null,
        transcriptKey: transcript,
        session: { sessionId: 'chat', readPhase: 'ready' },
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceId: 'folder:home',
        isVisible: visible,
        loadEarlier,
        holdHistory: noop,
        releaseHistory,
        beginQuestionRetention,
        scrollRef,
        scrollMessageToTop: noop,
        readerLeavesEnd: noop,
        readerAtEnd: () => true,
        scrollToBottom: noop
      })
      return { ...navigation, railJump: request.railJump }
    },
    { initialProps: { visible: true, transcript: 'chat' } }
  )
  return { ...view, loadEarlier, releaseHistory, finishQuestion, page }
}

it('releases and reports the current question when two host reads are superseded', async () => {
  const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
  startQuestion()
  const chat = mountPendingQuestion(false, true)
  await waitFor(() => expect(chat.loadEarlier).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(useBotItemQuestionChatTarget.getState().target).toBeNull())
  expect(chat.releaseHistory).not.toHaveBeenCalled()
  expect(chat.finishQuestion).toHaveBeenCalledExactlyOnceWith(false)
  expect(notice).toHaveBeenCalledOnce()
  chat.unmount()
  notice.mockRestore()
})

it('a deliberate navigation retires the pending question across a remount', async () => {
  startQuestion()
  const chat = mountPendingQuestion()
  await waitFor(() => expect(chat.loadEarlier).toHaveBeenCalledOnce())
  expect(useBotItemQuestionChatTarget.getState().claimed).toBe(true)
  act(() => chat.result.current.beginNavigation())
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  await act(async () => {
    chat.page.resolve('applied')
    await Promise.resolve()
  })
  chat.rerender({ visible: false, transcript: 'chat' })
  chat.rerender({ visible: true, transcript: 'chat' })
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
  chat.unmount()
})

it('a deliberate navigation cancels a question whose row has not landed', async () => {
  startQuestion()
  const chat = mountPendingQuestion(true)
  await waitFor(() =>
    expect(chat.result.current.railJump?.botQuestion?.questionId).toBe('question')
  )
  act(() => chat.result.current.beginNavigation())
  expect(chat.result.current.railJump).toBeNull()
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  chat.rerender({ visible: false, transcript: 'chat' })
  chat.rerender({ visible: true, transcript: 'chat' })
  expect(chat.result.current.railJump).toBeNull()
  chat.unmount()
})

it('an unfinished question survives a remount without a newer navigation', async () => {
  const requestId = startQuestion()
  const chat = mountPendingQuestion()
  await waitFor(() => expect(chat.loadEarlier).toHaveBeenCalledOnce())
  chat.rerender({ visible: false, transcript: 'chat' })
  chat.rerender({ visible: true, transcript: 'chat' })
  await waitFor(() => expect(chat.loadEarlier).toHaveBeenCalledTimes(2))
  expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(requestId)
  chat.unmount()
  await act(async () => {
    chat.page.resolve('applied')
    await Promise.resolve()
  })
})

it.each([false, true])(
  'settles a question when its transcript changes during %s',
  async (loaded) => {
    const notice = vi.spyOn(toast, 'info').mockImplementation(() => '')
    startQuestion()
    const chat = mountPendingQuestion(loaded)
    await waitFor(() =>
      loaded
        ? expect(chat.result.current.railJump?.botQuestion).toBeDefined()
        : expect(chat.loadEarlier).toHaveBeenCalledOnce()
    )
    chat.rerender({ visible: true, transcript: 'cleared' })
    expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
    expect(chat.finishQuestion).toHaveBeenCalledExactlyOnceWith(false)
    expect(notice).toHaveBeenCalledOnce()
    let newer = 0
    act(() => {
      newer = startQuestion()
    })
    await act(async () => {
      chat.page.resolve('exhausted')
      await Promise.resolve()
    })
    expect(useBotItemQuestionChatTarget.getState().target?.requestId).toBe(newer)
    chat.unmount()
    notice.mockRestore()
  }
)
