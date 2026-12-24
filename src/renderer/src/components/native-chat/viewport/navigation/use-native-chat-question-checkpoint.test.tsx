// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { AgentSessionHistoryResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useStructuredAgentSessionHistoryWindow } from '../../session/structured/read/use-structured-agent-session-history-window'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  completeBotItemQuestionFailure,
  consumeBotItemQuestion,
  targetBotItemQuestion,
  type BotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useNativeChatQuestionCheckpoint } from './use-native-chat-question-checkpoint'
import { useNativeChatNavigationRequest } from './use-native-chat-navigation-request'

const callMock = vi.fn()
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callMock(...args)
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))

afterEach(() => {
  cleanup()
  cancelBotItemQuestionOpen()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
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
const slot: NativeChatTranscriptSlot = {
  kind: 'message',
  message: { id: 'older', role: 'user', source: 'transcript', timestamp: null, blocks: [] },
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
const slots = [slot]

function target(tabId?: string): BotItemQuestionChatTarget {
  const value: BotItemQuestionChatTarget = {
    requestId: beginBotItemQuestionOpen(),
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    ...(tabId ? { tabId } : {}),
    workspaceId: 'folder:home',
    itemUid: 'item',
    questionId: 'question'
  }
  targetBotItemQuestion(value)
  return value
}

function syntheticRoot() {
  const root = document.createElement('div')
  root.innerHTML = '<div data-native-chat-window><div data-index="0"></div></div>'
  const row = root.querySelector('[data-index]')
  if (!row) {
    throw new Error('Synthetic row missing')
  }
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 100))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 100, 60))
  return root
}

function mount() {
  const root = syntheticRoot()
  return renderHook(
    ({ visible, key }: { visible: boolean; key: string }) => {
      const scrollRef = useRef<HTMLDivElement>(root)
      const history = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 'chat', 'epoch')
      const request = useNativeChatNavigationRequest(slots, key, visible)
      const checkpoint = useNativeChatQuestionCheckpoint({
        session: {
          sessionId: 'chat',
          beginQuestionLive: history.state ? history.beginQuestionLive : undefined,
          olderHistoryGeneration: history.state ? -history.generation : 0
        },
        request,
        slots,
        waitingSlots: [],
        scrollRef,
        isVisible: visible
      })
      return { history, request, checkpoint }
    },
    { initialProps: { visible: true, key: 'transcript' } }
  )
}

async function showHistory(chat: ReturnType<typeof mount>) {
  callMock.mockResolvedValue(page)
  await act(async () => {
    expect(await chat.result.current.history.open(1)).toBe(true)
  })
}

it('restores the same historical state and logical row offset after a current failure', async () => {
  const chat = mount()
  await showHistory(chat)
  const before = chat.result.current.history.state
  const request = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(request)).toBe(true)
  })
  expect(chat.result.current.history.state).toBeNull()
  act(() => {
    const restore = chat.result.current.checkpoint.finish(request, true)
    expect(restore).toBeDefined()
    restore?.(completeBotItemQuestionFailure(request))
  })
  expect(chat.result.current.history.state).toBe(before)
  expect(chat.result.current.request.railJump?.messageId).toBe('older')
  expect(chat.result.current.request.railJump?.offset).toBe(20)
})

it('discards the checkpoint on landing or an ownership move', async () => {
  const chat = mount()
  await showHistory(chat)
  const first = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(first)).toBe(true)
    chat.result.current.checkpoint.finish(first, false)
    consumeBotItemQuestion(first)
  })
  expect(chat.result.current.history.state).toBeNull()
  await showHistory(chat)
  const second = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(second)).toBe(true)
  })
  act(() => {
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'folder:home')]: 'other-window'
      }
    })
  })
  expect(chat.result.current.checkpoint.finish(second, true)).toBeUndefined()
  expect(chat.result.current.history.state).toBeNull()
  expect(chat.result.current.request.railJump).toBeNull()
})

it.each([false, true])(
  'reattaches a checkpoint to a remounted view while its session survives, replaced: %s',
  async (replaced) => {
    const root = syntheticRoot()
    type History = ReturnType<typeof useStructuredAgentSessionHistoryWindow>
    type View = {
      checkpoint: ReturnType<typeof useNativeChatQuestionCheckpoint>
      request: ReturnType<typeof useNativeChatNavigationRequest>
    }
    const holder: { history?: History; view?: View } = {}
    function Child({ history }: { history: History }) {
      const scrollRef = useRef<HTMLDivElement>(root)
      const request = useNativeChatNavigationRequest(slots, 'transcript', true)
      const checkpoint = useNativeChatQuestionCheckpoint({
        session: {
          sessionId: 'chat',
          beginQuestionLive: history.state ? history.beginQuestionLive : undefined,
          olderHistoryGeneration: history.state ? -history.generation : 0
        },
        request,
        slots,
        waitingSlots: [],
        scrollRef,
        isVisible: true
      })
      holder.view = { checkpoint, request }
      return null
    }
    function Parent({ mounted }: { mounted: boolean }) {
      const history = useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 'chat', 'epoch')
      holder.history = history
      return mounted ? <Child history={history} /> : null
    }
    function currentHistory(): History {
      if (!holder.history) {
        throw new Error('Missing history')
      }
      return holder.history
    }
    function currentView(): View {
      if (!holder.view) {
        throw new Error('Missing view')
      }
      return holder.view
    }
    callMock.mockResolvedValue(page)
    const rendered = render(<Parent mounted />)
    await act(async () => {
      expect(await currentHistory().open(1)).toBe(true)
    })
    const before = currentHistory().state
    let request = target('tab')
    act(() => {
      expect(currentView().checkpoint.begin(request)).toBe(true)
    })
    const staleFinish = currentView().checkpoint.finish
    rendered.rerender(<Parent mounted={false} />)
    rendered.rerender(<Parent mounted />)
    act(() => {
      currentView().checkpoint.attach(request)
    })
    expect(staleFinish(request, true)).toBeUndefined()
    if (replaced) {
      act(() => {
        request = target('tab')
        currentView().checkpoint.attach(request)
      })
    }
    act(() => {
      const restore = currentView().checkpoint.finish(request, true)
      restore?.(completeBotItemQuestionFailure(request))
    })
    expect(currentHistory().state).toBe(before)
    expect(currentView().request.railJump?.offset).toBe(20)
  }
)

it('a newer question and reader input prevent a detached failure from restoring', async () => {
  const chat = mount()
  await showHistory(chat)
  const first = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(first)).toBe(true)
  })
  act(() => {
    const restore = chat.result.current.checkpoint.finish(first, true)
    const completed = completeBotItemQuestionFailure(first)
    target()
    restore?.(completed)
  })
  expect(chat.result.current.history.state).toBeNull()
  expect(chat.result.current.request.railJump).toBeNull()
  await showHistory(chat)
  const second = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(second)).toBe(true)
  })
  act(() => {
    const restore = chat.result.current.checkpoint.finish(second, true)
    restore?.(completeBotItemQuestionFailure(second))
    chat.result.current.checkpoint.discard()
  })
  expect(chat.result.current.history.state).toBeNull()
  expect(chat.result.current.request.railJump).toBeNull()
})

it('retains a checkpoint across a hidden view and detaches stale view callbacks', async () => {
  const chat = mount()
  await showHistory(chat)
  const before = chat.result.current.history.state
  const request = target()
  act(() => {
    expect(chat.result.current.checkpoint.begin(request)).toBe(true)
  })
  chat.rerender({ visible: false, key: 'transcript' })
  chat.rerender({ visible: true, key: 'transcript' })
  act(() => {
    chat.result.current.checkpoint.attach(request)
  })
  act(() => {
    const restore = chat.result.current.checkpoint.finish(request, true)
    restore?.(completeBotItemQuestionFailure(request))
  })
  expect(chat.result.current.history.state).toBe(before)
  expect(chat.result.current.request.railJump?.offset).toBe(20)
})
