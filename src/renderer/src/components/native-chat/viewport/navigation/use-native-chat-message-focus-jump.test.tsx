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

function makeSlot(id: string): NativeChatMessageSlot {
  const message: NativeChatMessage = {
    id,
    role: 'assistant',
    source: 'transcript',
    timestamp: null,
    blocks: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation reads only kind, message, turnKey and updates.
  return { kind: 'message', message, turnKey: id } as unknown as NativeChatMessageSlot
}

const slotRecent = makeSlot('msg-recent')
const slotOlder = makeSlot('msg-older')
const initialSlots = [slotRecent]
const pagedSlots = [slotOlder, slotRecent]

type ChatProps = {
  historyLoaded: boolean
  isVisible: boolean
  renderRows: boolean
}

function mountChat(
  options: {
    sessionId?: string
    subagentId?: string | null
    loadEarlierResult?: NativeChatOlderPageResult
    journalItems?: readonly AgentJournalRenderItem[]
    renderRows?: boolean
  } = {}
) {
  const sessionId = options.sessionId ?? 'chat-1'
  const subagentId = options.subagentId ?? null
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  const loadEarlier = vi.fn(() =>
    options.loadEarlierResult ? Promise.resolve(options.loadEarlierResult) : page.promise
  )
  const scrollMessageToTop = vi.fn()
  const releaseHistory = vi.fn()
  const noop = () => {}
  let latestNavigation: ReturnType<typeof useNativeChatNavigation> | null = null

  function Chat({ historyLoaded, isVisible, renderRows }: ChatProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = historyLoaded ? pagedSlots : initialSlots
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
      releaseHistory,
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
    historyLoaded: false,
    isVisible: true,
    renderRows: options.renderRows ?? true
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

    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
    })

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
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
    })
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

    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'approval-1', 5_000)
    })
    await expect(pending.promise).resolves.toBe(false)
    expect(chat.loadEarlier).not.toHaveBeenCalled()
    expect(chat.scrollMessageToTop).not.toHaveBeenCalled()
    expect(chat.releaseHistory).toHaveBeenCalledOnce()
  })

  it('pages older history until the requested message loads, then scrolls and resolves true', async () => {
    const { page, loadEarlier, scrollMessageToTop, rerenderLoaded } = mountChat()
    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-older', 5_000)
    })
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
    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-older', 6_000)
    })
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
    let pending!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      pending = requestAgentChatMessageFocus('chat-1', 'msg-missing', 5_000)
    })
    await expect(pending.promise).resolves.toBe(false)
    expect(loadEarlier).toHaveBeenCalledOnce()
    expect(releaseHistory).toHaveBeenCalledOnce()
    expect(scrollMessageToTop).not.toHaveBeenCalled()
  })

  it('supersedes an earlier pending request without cancelling a newer navigation or subagent sheet', async () => {
    mountChat({ subagentId: 'sub-1' })
    const first = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
    expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-recent')
    const second = requestAgentChatMessageFocus('chat-1', 'msg-other', 5_000)
    await expect(first.promise).resolves.toBe(false)
    second.cancel()
    await expect(second.promise).resolves.toBe(false)
    cleanup()

    const chat = mountChat({ renderRows: false })
    let stale!: ReturnType<typeof requestAgentChatMessageFocus>
    act(() => {
      stale = requestAgentChatMessageFocus('chat-1', 'msg-older', 5_000)
    })
    // A newer user rail selection takes over; cancelling the superseded focus request must not abort it.
    act(() => {
      chat.navigation().selectRailItem({ id: 'msg-recent', slotIndex: 0 })
    })
    await expect(stale.promise).resolves.toBe(false)
    stale.cancel()
    act(() => chat.update({ renderRows: true }))
    await waitFor(() => expect(chat.scrollMessageToTop).toHaveBeenCalledOnce())
    expect(chat.releaseHistory).not.toHaveBeenCalled()
  })
})
