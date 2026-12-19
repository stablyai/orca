import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getNativeChatExitSuppressRemainingMs,
  NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS,
  NATIVE_CHAT_EXIT_SUPPRESS_PANE_CACHE_MAX,
  recordNativeChatOptimisticSendForExitGuard,
  scheduleNativeChatExitRecheckAfterSuppression,
  shouldSuppressNativeChatExitForPane
} from './native-chat-exit-suppress'
import { resolveNativeChatLeafRoute } from './pane/routing/native-chat-leaf-routing'
import {
  appendPendingSendCache,
  clearPendingSendCacheForTests,
  shouldSuppressNativeChatExitForPane as shouldSuppressPendingExit,
  writePendingSendCache
} from './session/terminal/delivery/native-chat-pending'

afterEach(() => {
  vi.useRealTimers()
  clearPendingSendCacheForTests()
})

describe('shouldSuppressNativeChatExitForPane', () => {
  it('suppresses when pending entries exist for the pane', () => {
    const cache = new Map([['tab:leaf\0codex', [{ sentAt: 10 }]]])
    expect(shouldSuppressNativeChatExitForPane('tab:leaf', cache, 11)).toBe(true)
  })

  it('suppresses within grace after recording a send even if pending is empty', () => {
    recordNativeChatOptimisticSendForExitGuard('tab:leaf', 1_000)
    const empty = new Map<string, { sentAt: number }[]>()
    expect(
      shouldSuppressNativeChatExitForPane(
        'tab:leaf',
        empty,
        1_000 + NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS - 1
      )
    ).toBe(true)
    expect(
      shouldSuppressNativeChatExitForPane(
        'tab:leaf',
        empty,
        1_000 + NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS
      )
    ).toBe(false)
  })

  it('does not suppress other panes', () => {
    recordNativeChatOptimisticSendForExitGuard('tab:leaf-a', 50)
    const cache = new Map([['tab:leaf-a\0codex', [{ sentAt: 50 }]]])
    expect(shouldSuppressNativeChatExitForPane('tab:leaf-b', cache, 60)).toBe(false)
  })

  it('reports remaining grace ms for post-suppress re-evaluation', () => {
    recordNativeChatOptimisticSendForExitGuard('tab:leaf', 1_000)
    expect(getNativeChatExitSuppressRemainingMs('tab:leaf', 1_000 + 1_000)).toBe(
      NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS - 1_000
    )
    expect(
      getNativeChatExitSuppressRemainingMs(
        'tab:leaf',
        1_000 + NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS
      )
    ).toBe(0)
  })

  it('bounds remembered pane timestamps and evicts the oldest pane', () => {
    const empty = new Map<string, { sentAt: number }[]>()
    for (let index = 0; index <= NATIVE_CHAT_EXIT_SUPPRESS_PANE_CACHE_MAX; index += 1) {
      recordNativeChatOptimisticSendForExitGuard(`tab:leaf-${index}`, 1_000)
    }

    expect(shouldSuppressNativeChatExitForPane('tab:leaf-0', empty, 1_001)).toBe(false)
    expect(
      shouldSuppressNativeChatExitForPane(
        `tab:leaf-${NATIVE_CHAT_EXIT_SUPPRESS_PANE_CACHE_MAX}`,
        empty,
        1_001
      )
    ).toBe(true)
  })

  it('does not replay a delayed exit after the chat agent becomes eligible again', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_000))
    recordNativeChatOptimisticSendForExitGuard('tab:leaf', 1_000)
    const timerRef: { current: ReturnType<typeof setTimeout> | null } = { current: null }
    const isEligibleRef = { current: () => true }
    const exitedLeafIds: string[] = []
    const onAgentExitedRef = { current: (leafId: string) => exitedLeafIds.push(leafId) }

    scheduleNativeChatExitRecheckAfterSuppression({
      paneKey: 'tab:leaf',
      leafId: 'leaf',
      timerRef,
      isChatEligibleForLeafRef: isEligibleRef,
      onAgentExitedRef
    })
    vi.advanceTimersByTime(NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS)
    expect(exitedLeafIds).toEqual([])

    isEligibleRef.current = () => false
    recordNativeChatOptimisticSendForExitGuard('tab:leaf', Date.now())
    scheduleNativeChatExitRecheckAfterSuppression({
      paneKey: 'tab:leaf',
      leafId: 'leaf',
      timerRef,
      isChatEligibleForLeafRef: isEligibleRef,
      onAgentExitedRef
    })
    vi.advanceTimersByTime(NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS)
    expect(exitedLeafIds).toEqual(['leaf'])
  })
})

describe('native-chat exit suppression integration', () => {
  it('uses pending sends and the post-send grace window from the delivery cache', () => {
    const scope = { paneKey: 'tab-1:leaf-a', agent: 'codex' }
    const sentAt = 1_000
    appendPendingSendCache(scope, { id: 'p1', text: 'ordinary prose', sentAt })

    expect(shouldSuppressPendingExit(scope.paneKey, sentAt + 10)).toBe(true)
    writePendingSendCache(scope, [])
    expect(
      shouldSuppressPendingExit(scope.paneKey, sentAt + NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS - 1)
    ).toBe(true)
    expect(
      shouldSuppressPendingExit(scope.paneKey, sentAt + NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS)
    ).toBe(false)
  })

  it('keeps a mounted chat leaf on a transient confirmed exit but exits after the leaf closes', () => {
    expect(
      resolveNativeChatLeafRoute({
        isChatViewMode: true,
        chatLeafId: 'agent-leaf',
        activeLeafId: 'agent-leaf',
        chatLeafStillMounted: true,
        activeLeafIsEligible: true,
        chatLeafHasConfirmedAgentExit: true,
        suppressExitChat: true
      })
    ).toEqual({ chatLeafId: 'agent-leaf', exitChat: false })
    expect(
      resolveNativeChatLeafRoute({
        isChatViewMode: true,
        chatLeafId: 'closed-leaf',
        activeLeafId: 'shell-leaf',
        chatLeafStillMounted: false,
        activeLeafIsEligible: false,
        chatLeafHasConfirmedAgentExit: true,
        suppressExitChat: true
      })
    ).toEqual({ chatLeafId: null, exitChat: true })
  })

  it('does not retarget to an eligible sibling while suppression is active', () => {
    expect(
      resolveNativeChatLeafRoute({
        isChatViewMode: true,
        chatLeafId: 'sending-leaf',
        activeLeafId: 'agent-sibling',
        chatLeafStillMounted: true,
        activeLeafIsEligible: true,
        chatLeafHasConfirmedAgentExit: true,
        suppressExitChat: true
      })
    ).toEqual({ chatLeafId: 'sending-leaf', exitChat: false })
  })

  it('keeps an eligible owner in Chat when a delayed exit is rechecked after recovery', () => {
    expect(
      resolveNativeChatLeafRoute({
        isChatViewMode: true,
        chatLeafId: 'recovered-leaf',
        activeLeafId: 'recovered-leaf',
        chatLeafStillMounted: true,
        activeLeafIsEligible: true,
        chatLeafHasConfirmedAgentExit: false
      })
    ).toEqual({ chatLeafId: 'recovered-leaf', exitChat: false })
  })
})
