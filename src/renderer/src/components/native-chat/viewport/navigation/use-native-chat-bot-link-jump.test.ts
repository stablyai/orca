// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import { targetBotLinkItemAndTell } from '@/lib/agent-session/open/bot-link-item-outcome'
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
  const shown = buildNativeChatTranscriptSlots({
    messages: [message],
    turnKeys: ['turn'],
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    expandedTurnKeys: new Set(['turn']),
    turnDiffs: new Map(),
    isWorking: false,
    lifecycleWorking: false
  })
  const loadEarlier = vi.fn(async () => 'exhausted' as const)
  const scrollRef = { current: document.createElement('div') }
  const folded: readonly NativeChatTranscriptSlot[] = []
  let open: () => void = NOOP
  const view = renderHook(
    ({ slots }: { slots: readonly NativeChatTranscriptSlot[] }) => {
      const request = useNativeChatNavigationRequest(slots, 'transcript', true)
      useNativeChatNavigation({
        request,
        rail: { items: [], onActivate: NOOP },
        slots,
        waitingSlots: [],
        conversation: [message],
        subagentRows: new Map(),
        roster: undefined,
        journalItems: [],
        subagentId: null,
        transcriptKey: 'transcript',
        session: { sessionId: 'chat', readPhase: 'ready', readCurrent: true },
        catchUp: null,
        isVisible: true,
        loadEarlier,
        holdHistory: NOOP,
        releaseHistory: NOOP,
        scrollRef,
        scrollMessageToTop: NOOP,
        readerLeavesEnd: NOOP,
        readerAtEnd: () => true,
        scrollToBottom: NOOP,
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
