// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  requestAgentChatMessageFocus,
  useAgentChatMessageFocusTarget
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))

const makeSlot = (id: string, extra?: Partial<NativeChatMessageSlot>) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation reads only kind, message, turnKey, drawsMessage and updates.
  ({
    kind: 'message',
    message: {
      id,
      role: 'assistant',
      source: 'transcript',
      timestamp: null,
      blocks: []
    } satisfies NativeChatMessage,
    turnKey: id,
    ...extra
  }) as unknown as NativeChatMessageSlot

const initialSlots = [makeSlot('msg-recent')]
const pagedSlots = [makeSlot('msg-older'), initialSlots[0]!]

type ChatProps = {
  sessionId: string
  historyLoaded: boolean
  isVisible: boolean
  renderRows: boolean
  slots?: NativeChatMessageSlot[]
}

function focusMessage(messageId: string, timeoutMs = 5_000) {
  let pending!: ReturnType<typeof requestAgentChatMessageFocus>
  act(() => {
    pending = requestAgentChatMessageFocus('chat-1', messageId, timeoutMs)
  })
  return pending
}

function mountChat(
  options: {
    sessionId?: string
    subagentId?: string | null
    loadEarlierResult?: NativeChatOlderPageResult
    journalItems?: readonly AgentJournalRenderItem[]
    renderRows?: boolean
    slots?: NativeChatMessageSlot[]
  } = {}
) {
  const initialSessionId = options.sessionId ?? 'chat-1'
  const subagentId = options.subagentId ?? null
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  const loadEarlier = vi.fn(() =>
    options.loadEarlierResult ? Promise.resolve(options.loadEarlierResult) : page.promise
  )
  const scrollMessageToTop = vi.fn()
  const releaseHistory = vi.fn<(sessionId: string) => void>()
  const noop = () => {}
  let latestNavigation: ReturnType<typeof useNativeChatNavigation> | null = null

  function Chat({
    sessionId,
    historyLoaded,
    isVisible,
    renderRows,
    slots: customSlots
  }: ChatProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = customSlots ?? (historyLoaded ? pagedSlots : initialSlots)
    const request = useNativeChatNavigationRequest(slots, sessionId, isVisible)
    const railItem = {
      id: 'msg-recent',
      slotIndex: slots.length - 1,
      text: 'recent',
      hasImages: false,
      timestamp: null
    }
    latestNavigation = useNativeChatNavigation({
      request,
      rail: { items: [railItem], onActivate: noop },
      slots,
      waitingSlots: [],
      conversation: slots.map((slot) => slot.message),
      subagentRows: new Map(),
      roster: undefined,
      journalItems: options.journalItems,
      subagentId,
      transcriptKey: sessionId,
      session: { sessionId, readPhase: 'ready' },
      isVisible,
      loadEarlier,
      holdHistory: noop,
      releaseHistory: () => releaseHistory(sessionId),
      scrollRef,
      scrollMessageToTop,
      readerLeavesEnd: noop,
      readerAtEnd: () => true,
      scrollToBottom: noop
    })
    return (
      <div ref={scrollRef} data-reveal-index={request.revealIndex}>
        <div data-native-chat-window="">
          {renderRows &&
            slots.map((slot, index) => (
              <div
                key={slot.message.id}
                data-index={index}
                data-native-chat-message-id={slot.message.id}
              >
                {slot.message.id}
              </div>
            ))}
        </div>
      </div>
    )
  }

  let state: ChatProps = {
    sessionId: initialSessionId,
    historyLoaded: false,
    isVisible: true,
    renderRows: options.renderRows ?? true,
    slots: options.slots
  }
  const view = render(<Chat {...state} />)
  const update = (patch: Partial<ChatProps>) => {
    state = { ...state, ...patch }
    view.rerender(<Chat {...state} />)
  }
  return {
    view,
    page,
    loadEarlier,
    scrollMessageToTop,
    releaseHistory,
    update,
    navigation: () => latestNavigation!,
    rerenderLoaded: () => update({ historyLoaded: true })
  }
}

afterEach(() => {
  cleanup()
  useAgentChatMessageFocusTarget.setState({ target: null })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useNativeChatMessageFocusJump', () => {
  it('scrolls to and highlights a loaded message and resolves true', async () => {
    const animate = vi.fn((_keyframes?: unknown, _options?: unknown) => ({
      onfinish: null,
      cancel: vi.fn()
    }))
    const { view, scrollMessageToTop } = mountChat()
    const row = view.container.querySelector<HTMLElement>(
      '[data-native-chat-message-id="msg-recent"]'
    )!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom does not implement Web Animations API on Element.
    row.animate = animate as unknown as HTMLElement['animate']

    const pending = focusMessage('msg-recent')

    await expect(pending.promise).resolves.toBe(true)
    expect(scrollMessageToTop).toHaveBeenCalledOnce()
    expect(scrollMessageToTop.mock.calls[0]?.[0]).toBe(row)
    await waitFor(() => expect(animate).toHaveBeenCalledOnce())
    expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 1500 })
  })

  it('waits for a virtualized row to mount before resolving true and resolves false if hidden', async () => {
    const chat = mountChat({ renderRows: false })
    let settled: boolean | undefined
    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
      void pending.promise.then((value) => {
        settled = value
      })
    })
    await Promise.resolve()
    expect(settled).toBeUndefined()
    expect(chat.scrollMessageToTop).not.toHaveBeenCalled()

    act(() => chat.update({ renderRows: true }))
    await expect(pending.promise).resolves.toBe(true)
    expect(chat.scrollMessageToTop).toHaveBeenCalledOnce()

    act(() => chat.update({ renderRows: false }))
    pending = focusMessage('msg-recent')
    act(() => chat.update({ isVisible: false }))
    await expect(pending.promise).resolves.toBe(false)
    expect(chat.releaseHistory).toHaveBeenCalled()
  })

  it('does not claim scroll success for a pending approval item with no rendered slot', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: step reads only itemId and body.kind/resolution.state.
    const pendingApproval = {
      itemId: 'approval-1',
      body: { kind: 'approval', resolution: { state: 'pending' } }
    } as unknown as AgentJournalRenderItem
    const chat = mountChat({ journalItems: [pendingApproval] })

    const pending = focusMessage('approval-1')
    await expect(pending.promise).resolves.toBe(false)
    expect(chat.loadEarlier).not.toHaveBeenCalled()
    expect(chat.scrollMessageToTop).not.toHaveBeenCalled()
    expect(chat.releaseHistory).toHaveBeenCalledOnce()
  })

  it('pages older history until the requested message loads, then scrolls and resolves true', async () => {
    const { page, loadEarlier, scrollMessageToTop, rerenderLoaded } = mountChat()
    const pending = focusMessage('msg-older')
    await waitFor(() => expect(loadEarlier).toHaveBeenCalledOnce())
    act(() => {
      rerenderLoaded()
      page.resolve('applied')
    })
    await expect(pending.promise).resolves.toBe(true)
    await waitFor(() => expect(scrollMessageToTop).toHaveBeenCalledOnce())
    expect(scrollMessageToTop.mock.calls[0]?.[0]?.dataset.nativeChatMessageId).toBe('msg-older')
  })

  it('aborts pending paging and releases history on timeout so a late page cannot scroll', async () => {
    vi.useFakeTimers()
    const chat = mountChat()
    const pending = focusMessage('msg-older', 6_000)
    expect(chat.loadEarlier).toHaveBeenCalledOnce()

    await act(async () => {
      vi.advanceTimersByTime(6_000)
    })
    await expect(pending.promise).resolves.toBe(false)
    expect(chat.releaseHistory).toHaveBeenCalledOnce()

    await act(async () => {
      chat.rerenderLoaded()
      chat.page.resolve('applied')
      await Promise.resolve()
    })
    expect(chat.scrollMessageToTop).not.toHaveBeenCalled()
    expect(chat.releaseHistory).toHaveBeenCalledOnce()
  })

  it('gracefully degrades when the requested message is not in the transcript', async () => {
    const { loadEarlier, scrollMessageToTop, releaseHistory } = mountChat({
      loadEarlierResult: 'exhausted'
    })
    const pending = focusMessage('msg-missing')
    await expect(pending.promise).resolves.toBe(false)
    expect(loadEarlier).toHaveBeenCalledOnce()
    expect(releaseHistory).toHaveBeenCalledOnce()
    expect(scrollMessageToTop).not.toHaveBeenCalled()
  })

  it('supersedes an earlier pending request without cancelling a newer navigation or releasing history', async () => {
    mountChat({ subagentId: 'sub-1' })
    const first = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
    expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-recent')
    const second = requestAgentChatMessageFocus('chat-1', 'msg-other', 5_000)
    await expect(first.promise).resolves.toBe(false)
    second.cancel()
    await expect(second.promise).resolves.toBe(false)
    cleanup()

    const chat = mountChat({ renderRows: false })
    // Loaded slot with unmounted row: focus jump is in the queued rail-landing phase.
    let stale = focusMessage('msg-recent')
    act(() => {
      chat.navigation().selectRailItem({ id: 'msg-recent', slotIndex: 0 })
    })
    await expect(stale.promise).resolves.toBe(false)
    expect(chat.releaseHistory).not.toHaveBeenCalled()
    stale.cancel()
    act(() => chat.update({ renderRows: true }))
    await waitFor(() => expect(chat.scrollMessageToTop).toHaveBeenCalledOnce())
    expect(chat.releaseHistory).not.toHaveBeenCalled()

    // Timeout during a queued rail jump (not superseded) still releases history.
    vi.useFakeTimers()
    act(() => chat.update({ renderRows: false }))
    stale = focusMessage('msg-recent')
    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    await expect(stale.promise).resolves.toBe(false)
    expect(chat.releaseHistory).toHaveBeenCalledOnce()
  })

  it('does not release the new session history hold when switching sessions mid-jump', async () => {
    const pagingChat = mountChat()
    const paging = focusMessage('msg-older')
    await waitFor(() => expect(pagingChat.loadEarlier).toHaveBeenCalledOnce())
    act(() => pagingChat.update({ sessionId: 'chat-2' }))
    await expect(paging.promise).resolves.toBe(false)
    expect(pagingChat.releaseHistory).not.toHaveBeenCalled()
    cleanup()

    const railChat = mountChat({ renderRows: false })
    const queued = focusMessage('msg-recent')
    act(() => railChat.update({ sessionId: 'chat-2' }))
    await expect(queued.promise).resolves.toBe(false)
    expect(railChat.releaseHistory).not.toHaveBeenCalled()
  })

  it('resolves false for a folded status-only row with drawsMessage: false', async () => {
    const chat = mountChat({
      slots: [makeSlot('msg-folded', { drawsMessage: false })]
    })
    const pending = focusMessage('msg-folded')
    await expect(pending.promise).resolves.toBe(false)
    expect(chat.scrollMessageToTop).not.toHaveBeenCalled()
    expect(chat.releaseHistory).toHaveBeenCalledOnce()
  })
})
