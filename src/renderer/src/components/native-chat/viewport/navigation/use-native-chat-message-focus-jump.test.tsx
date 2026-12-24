// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  requestAgentChatMessageFocus,
  useAgentChatMessageFocusTarget
} from '@/lib/agent-session/open/agent-chat-message-focus-target'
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
  return {
    kind: 'message',
    message,
    updates: undefined,
    turnKey: id,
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
}

const slotRecent = makeSlot('msg-recent')
const slotOlder = makeSlot('msg-older')
const initialSlots = [slotRecent]
const pagedSlots = [slotOlder, slotRecent]

function mountChat(
  options: {
    sessionId?: string
    subagentId?: string | null
    loadEarlierResult?: NativeChatOlderPageResult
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

  function Chat({ historyLoaded }: { historyLoaded: boolean }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = historyLoaded ? pagedSlots : initialSlots
    const request = useNativeChatNavigationRequest(slots, sessionId, true)
    useNativeChatNavigation({
      request,
      rail: { items: [], onActivate: noop },
      slots,
      waitingSlots: [],
      conversation: slots.map((slot) => slot.message),
      subagentRows: new Map(),
      roster: undefined,
      journalItems: undefined,
      subagentId,
      transcriptKey: sessionId,
      session: { sessionId, readPhase: 'ready' },
      isVisible: true,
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
      <div ref={scrollRef}>
        <div data-native-chat-window="">
          {slots.map((slot, index) => (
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

  const view = render(<Chat historyLoaded={false} />)
  return {
    view,
    page,
    loadEarlier,
    scrollMessageToTop,
    releaseHistory,
    rerenderLoaded: () => view.rerender(<Chat historyLoaded />)
  }
}

afterEach(() => {
  cleanup()
  useAgentChatMessageFocusTarget.setState({ target: null })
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

  it('supersedes an earlier pending request and ignores subagent sheets', async () => {
    mountChat({ subagentId: 'sub-1' })

    const first = requestAgentChatMessageFocus('chat-1', 'msg-recent', 5_000)
    // Subagent sheet must not consume the main chat's focus target.
    expect(useAgentChatMessageFocusTarget.getState().target?.messageId).toBe('msg-recent')

    const second = requestAgentChatMessageFocus('chat-1', 'msg-other', 5_000)
    await expect(first.promise).resolves.toBe(false)
    second.cancel()
    await expect(second.promise).resolves.toBe(false)
  })
})
