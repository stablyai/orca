// One navigation at a time — a rail pick or a diff reveal — pinned until it lands; rail picks and a subagent view's history page through one cancellable history loop.

import { useCallback, useEffect, useState } from 'react'
import { latestAgentSessionContextClearSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatDiffTarget } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'
import type { NativeChatCatchUp } from '../history/native-chat-catch-up'
import type { NativeChatOlderHistoryAutoload } from '../history/use-native-chat-older-history-autoload'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { nativeChatSubagentHistoryStep } from '../../subagents/native-chat-subagent-history'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKeyAt
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatRailJumpStep, useNativeChatHistoryJump } from './use-native-chat-history-jump'
import { useNativeChatRailJumpLanding } from './use-native-chat-rail-jump-landing'
import { useNativeChatBotLinkJump } from './use-native-chat-bot-link-jump'
import { useNativeChatMessageReveal } from './use-native-chat-message-reveal'
import {
  nativeChatReadingInset,
  useNativeChatReadingPosition,
  type NativeChatReadingPosition
} from './use-native-chat-reading-position'
import {
  geometryOf,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX
} from '../scroll/native-chat-autoscroll'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

export { useNativeChatNavigationRequest } from './use-native-chat-navigation-request'
export type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

/** A waiting message's drawn row: those rows sit after the window, unindexed. */
function waitingRowOf(
  container: HTMLElement | null,
  waitingSlots: readonly NativeChatTranscriptSlot[],
  messageId: string
): HTMLElement | null {
  const index = waitingSlots.findIndex(
    (_, at) => nativeChatSlotKeyAt(waitingSlots, at) === messageId
  )
  return index === -1
    ? null
    : (container?.querySelector<HTMLElement>(`[data-native-chat-waiting-index="${index}"]`) ?? null)
}

function useJumpBack({
  ownerKey,
  isVisible,
  scrollRef,
  capturePosition,
  beginNavigation,
  scrollToBottom,
  startHistoryJump
}: {
  ownerKey: string
  isVisible: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  capturePosition: ReturnType<typeof useNativeChatReadingPosition>['capturePosition']
  beginNavigation: () => void
  scrollToBottom: (reason: 'send') => void
  startHistoryJump: ReturnType<typeof useNativeChatHistoryJump>['start']
}) {
  const [saved, setSaved] = useState<{ owner: string; position: NativeChatReadingPosition } | null>(
    null
  )
  if (saved && saved.owner !== ownerKey) {
    setSaved(null)
  }
  const revealAfterSend = useCallback(() => {
    beginNavigation()
    const root = scrollRef.current
    const before = root?.scrollTop ?? 0
    const position = root && isVisible ? capturePosition(root, 'jump-back') : null
    scrollToBottom('send')
    if (
      position &&
      root &&
      root.scrollTop > before &&
      isNearBottom(geometryOf(root), NATIVE_CHAT_FOLLOW_REARM_PX)
    ) {
      setSaved({ owner: ownerKey, position })
    }
  }, [beginNavigation, capturePosition, isVisible, ownerKey, scrollRef, scrollToBottom])
  const jumpBack = useCallback(() => {
    if (!isVisible || !saved || saved.owner !== ownerKey) {
      return
    }
    setSaved(null)
    beginNavigation()
    const { messageId, offset, sequence, block } = saved.position
    startHistoryJump({ kind: 'item', id: messageId, offset, sequence, block })
  }, [beginNavigation, isVisible, ownerKey, saved, startHistoryJump])
  return {
    revealAfterSend,
    jumpBack: isVisible && saved?.owner === ownerKey ? jumpBack : undefined
  }
}

export function useNativeChatNavigation({
  request,
  rail,
  slots,
  waitingSlots,
  conversation,
  subagentRows,
  roster,
  journalItems,
  subagentId,
  subagentOpened,
  transcriptKey,
  session,
  catchUp,
  isVisible,
  loadEarlier,
  offerManualPaging,
  holdHistory,
  releaseHistory,
  scrollRef,
  scrollMessageToTop,
  readerLeavesEnd,
  readerAtEnd,
  scrollToBottom,
  expandFoldedItem
}: {
  request: NativeChatNavigationRequest
  rail: { items: readonly NativeChatRailItem[]; onActivate: (id: string) => void }
  slots: readonly NativeChatTranscriptSlot[]
  /** Rows held behind the running turn, drawn after the window. */
  waitingSlots: readonly NativeChatTranscriptSlot[]
  conversation: readonly NativeChatMessage[]
  subagentRows: ReadonlyMap<string, readonly NativeChatSubagentRow[]>
  roster: StructuredAgentSubagentRoster | undefined
  journalItems: readonly AgentJournalRenderItem[] | undefined
  /** A subagent's view, which pages older history until the agent's spawn is loaded. */
  subagentId: string | null
  /** The reader just opened it, rather than came back to it, so nothing it reads waits. */
  subagentOpened?: boolean
  /** This transcript within its chat tab: session, subagent and conversation. */
  transcriptKey: string
  session: Pick<NativeChatLiveSession, 'sessionId' | 'readPhase' | 'readCurrent' | 'returnToLive'>
  catchUp: NativeChatCatchUp
  isVisible: boolean
  loadEarlier: () => Promise<NativeChatOlderPageResult>
  offerManualPaging?: NativeChatOlderHistoryAutoload['offerManualPaging']
  /** Keeps paged history loaded while the reader stays at the end. */
  holdHistory: () => void
  releaseHistory: () => void
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  readerLeavesEnd: () => void
  readerAtEnd: (threshold?: number) => boolean
  scrollToBottom: (reason?: 'send') => void
  /** Opens the closed turn that hides this message; false when none does. */
  expandFoldedItem?: (itemId: string) => boolean
}) {
  const { issue, cancelRailJump, nextRequestId } = request
  const { sessionId, returnToLive, readPhase } = session
  const requestRailJump = useCallback(
    (item: Pick<NativeChatRailItem, 'id'>) => {
      issue({ kind: 'rail', messageId: item.id, requestId: nextRequestId(), highlight: true })
    },
    [issue, nextRequestId]
  )
  const historyJump = useNativeChatHistoryJump({
    step: (target) => {
      if (target.kind === 'item') {
        if (target.unfold && expandFoldedItem?.(target.id)) {
          return 'unfolding'
        }
        const pending = journalItems?.find((item) => item.itemId === target.id)?.body
        if (
          (pending?.kind === 'approval' || pending?.kind === 'question') &&
          pending.resolution.state === 'pending'
        ) {
          return 'landed'
        }
        const index = nativeChatSlotIndexOf(slots, target.id)
        const waiting =
          index < 0 && target.offset !== undefined
            ? waitingRowOf(scrollRef.current, waitingSlots, target.id)
            : null
        if (waiting) {
          readerLeavesEnd()
          scrollMessageToTop(
            waiting,
            'start',
            nativeChatReadingInset(waiting, target.offset, target.block)
          )
          return 'landed'
        }
        // A returning reader's row inside a collapsed turn is loaded but drawn by nothing; don't page for it.
        if (
          index < 0 &&
          target.offset !== undefined &&
          conversation.some((message) => message.id === target.id)
        ) {
          return 'stop'
        }
        // Loaded history already reached or passed this row's sequence anchor without finding it: confirmed gone.
        if (
          index < 0 &&
          target.sequence !== undefined &&
          journalItems !== undefined &&
          journalItems.length > 0 &&
          journalItems[0]!.sequence <= target.sequence
        ) {
          return 'stop'
        }
        if (index < 0) {
          return 'page'
        }
        issue({
          kind: 'rail',
          messageId: target.id,
          requestId: nextRequestId(),
          fromLink: true,
          offset: target.offset,
          block: target.block
        })
        return 'landed'
      }
      if (target.kind === 'rail') {
        return nativeChatRailJumpStep(rail.items, target.id, requestRailJump)
      }
      const step = nativeChatSubagentHistoryStep({
        agentId: target.agentId,
        conversation,
        subagentRows,
        roster,
        // The transcript starts at its latest /clear divider; scanned only when a page is in question.
        historyFloor: () => latestAgentSessionContextClearSequence(journalItems ?? [])
      })
      if (step === 'page') {
        const spawn = roster?.get(target.agentId)?.rosterPosition.sequence
        if (spawn !== undefined && journalItems?.length && journalItems[0]!.sequence <= spawn) {
          return 'stop'
        }
      }
      return step === 'cleared' ? 'stop' : step
    },
    sessionKey: request.ownerKey,
    readCurrent: session.readCurrent,
    catchUp: subagentOpened ? null : catchUp,
    oldestSequence: journalItems?.[0]?.sequence,
    isVisible,
    holdHistory,
    loadEarlier
  })
  const { start: startHistoryJump, abort: abortHistoryJump } = historyJump
  const beginNavigation = useCallback(() => {
    abortHistoryJump()
    cancelRailJump()
  }, [abortHistoryJump, cancelRailJump])
  // Abort paging navigation before any new jump so late history cannot pull the reader back.
  const selectRailItem = useCallback(
    (item: Pick<NativeChatRailItem, 'id' | 'slotIndex'>) => {
      beginNavigation()
      readerLeavesEnd()
      if (item.slotIndex === null) {
        returnToLive?.()
        startHistoryJump({ kind: 'rail', id: item.id })
        return
      }
      requestRailJump(item)
    },
    [beginNavigation, readerLeavesEnd, requestRailJump, returnToLive, startHistoryJump]
  )
  const revealDiff = useCallback(
    (target: NativeChatDiffTarget) => {
      beginNavigation()
      readerLeavesEnd()
      issue({ kind: 'diff', target: { ...target, requestId: nextRequestId() } })
    },
    [beginNavigation, issue, nextRequestId, readerLeavesEnd]
  )
  const sequenceOfSlot = (slot: NativeChatTranscriptSlot | undefined): number | undefined => {
    if (!slot) {
      return undefined
    }
    const message =
      slot.kind === 'subagent' ? subagentRows.get(slot.agentId)?.[0]?.message : slot.message
    if (!message) {
      return undefined
    }
    return (
      message.journalPosition?.sequence ??
      journalItems?.find((item) => item.itemId === message.id)?.sequence
    )
  }
  const { isRestoring, capturePosition } = useNativeChatReadingPosition({
    positionKey: transcriptKey,
    isVisible,
    ready: readPhase === 'ready',
    scrollRef,
    readerAtEnd,
    messageIdAt: (index) => nativeChatSlotKeyAt(slots, index),
    waitingMessageIdAt: (index) => nativeChatSlotKeyAt(waitingSlots, index),
    sequenceAt: (index) => sequenceOfSlot(slots[index]),
    waitingSequenceAt: (index) => sequenceOfSlot(waitingSlots[index]),
    jumpTo: ({ messageId, offset, sequence }, settled, budget) =>
      startHistoryJump({ kind: 'item', id: messageId, offset, sequence, budget }, settled),
    onGiveUp: (budget) => {
      if (subagentId === null) {
        releaseHistory()
        scrollToBottom()
        if (budget.pages === 0) {
          offerManualPaging?.('fill-only')
        }
        return
      }
      // The selected subagent still needs its spawn even if the bookmark spent every page.
      startHistoryJump({ kind: 'subagent', agentId: subagentId }, (result) => {
        if (result === 'budget-exhausted') {
          offerManualPaging?.()
        }
      })
    }
  })
  useEffect(() => {
    // A pending bookmark gets first use of the shared history jump.
    if (subagentId !== null && isVisible && readPhase === 'ready' && !isRestoring()) {
      startHistoryJump({ kind: 'subagent', agentId: subagentId })
    }
  }, [isVisible, readPhase, isRestoring, startHistoryJump, subagentId, request.ownerKey])
  useNativeChatBotLinkJump({
    isVisible,
    ready: readPhase === 'ready',
    sessionId,
    startHistoryJump,
    beginNavigation,
    cancelRailJump,
    releaseHistory,
    scrollToBottom
  })
  // A Find hit's loaded row; older history pages from the live tail, never from an older window.
  const revealItem = useCallback(
    (id: string, onFailed?: () => void) => {
      beginNavigation()
      readerLeavesEnd()
      startHistoryJump({ kind: 'item', id, budget: { pages: 0 }, unfold: true }, (result) => {
        if (result !== 'landed') {
          onFailed?.()
        }
      })
    },
    [beginNavigation, readerLeavesEnd, startHistoryJump]
  )
  const { revealAfterSend, jumpBack } = useJumpBack({
    ownerKey: request.ownerKey,
    isVisible,
    scrollRef,
    capturePosition,
    beginNavigation,
    scrollToBottom,
    startHistoryJump
  })
  const jumpToLatest = useCallback(() => {
    returnToLive?.()
    beginNavigation()
    scrollToBottom()
  }, [beginNavigation, returnToLive, scrollToBottom])
  const jumpToMessage = useCallback(
    (messageId: string) => {
      beginNavigation()
      readerLeavesEnd()
      issue({ kind: 'rail', messageId, requestId: nextRequestId() })
    },
    [beginNavigation, issue, nextRequestId, readerLeavesEnd]
  )
  useNativeChatMessageReveal({ slots, scrollRef, subagentId, jumpToMessage })
  useNativeChatRailJumpLanding({
    railJump: request.railJump,
    slots,
    scrollRef,
    isVisible,
    scrollMessageToTop,
    onActivate: rail.onActivate,
    onScroll: request.railJump?.fromLink ? readerLeavesEnd : undefined,
    release: issue
  })
  return {
    beginNavigation,
    selectRailItem,
    revealDiff,
    revealItem,
    revealAfterSend,
    jumpBack,
    jumpToLatest,
    returnToLive,
    pendingRailId: historyJump.pending?.kind === 'rail' ? historyJump.pending.id : null
  }
}
