// One navigation at a time — a rail pick or a diff reveal — pinned until it lands; rail picks and a subagent view's history page through one cancellable history loop.

import { useCallback, useEffect } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { latestAgentSessionContextClearSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatDiffTarget } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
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
import {
  botQuestionJumpStep,
  useNativeChatBotQuestionJump
} from './use-native-chat-bot-question-jump'
import { waitingRowOf, sequenceOfSlot } from './native-chat-waiting-row'
import { useNativeChatMessageReveal } from './use-native-chat-message-reveal'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'
import { useQuestionAwareNavigation } from '@/components/bots/items/bot-item-question-chat-target'

export { useNativeChatNavigationRequest } from './use-native-chat-navigation-request'
export type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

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
  transcriptKey,
  session,
  hostId,
  workspaceId,
  isVisible,
  loadEarlier,
  offerManualPaging,
  holdHistory,
  releaseHistory,
  beginQuestionRetention,
  scrollRef,
  scrollMessageToTop,
  readerLeavesEnd,
  readerAtEnd,
  scrollToBottom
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
  /** This transcript within its chat tab: session, subagent and conversation. */
  transcriptKey: string
  session: Pick<NativeChatLiveSession, 'sessionId' | 'readPhase' | 'readCurrent' | 'returnToLive'>
  hostId?: ExecutionHostId
  workspaceId?: string
  isVisible: boolean
  loadEarlier: () => Promise<NativeChatOlderPageResult>
  offerManualPaging?: NativeChatOlderHistoryAutoload['offerManualPaging']
  /** Keeps paged history loaded while the reader stays at the end. */
  holdHistory: () => void
  releaseHistory: () => void
  beginQuestionRetention?: () => (landed: boolean) => void
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  readerLeavesEnd: () => void
  readerAtEnd: () => boolean
  scrollToBottom: () => void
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
      if (target.kind === 'bot-question') {
        return botQuestionJumpStep(target, conversation, slots, request)
      }
      if (target.kind === 'item') {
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
          scrollMessageToTop(waiting, 'start', target.offset)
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
          holdHistory()
          return 'page'
        }
        issue({
          kind: 'rail',
          messageId: target.id,
          requestId: nextRequestId(),
          fromLink: true,
          offset: target.offset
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
        holdHistory()
      }
      return step === 'cleared' ? 'stop' : step
    },
    sessionKey: request.ownerKey,
    readCurrent: session.readCurrent,
    isVisible,
    loadEarlier
  })
  const { start: startHistoryJump, abort: abortHistoryJump } = historyJump
  const abortNavigation = useCallback(() => {
    abortHistoryJump()
    cancelRailJump()
  }, [abortHistoryJump, cancelRailJump])
  const questionScope = { visible: isVisible, hostId, workspaceId, sessionId }
  const beginNavigation = useQuestionAwareNavigation(abortNavigation, questionScope)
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
  const isRestoring = useNativeChatReadingPosition({
    positionKey: transcriptKey,
    isVisible,
    ready: readPhase === 'ready',
    scrollRef,
    readerAtEnd,
    messageIdAt: (index) => nativeChatSlotKeyAt(slots, index),
    waitingMessageIdAt: (index) => nativeChatSlotKeyAt(waitingSlots, index),
    sequenceAt: (index) => sequenceOfSlot(slots[index], subagentRows, journalItems),
    waitingSequenceAt: (index) => sequenceOfSlot(waitingSlots[index], subagentRows, journalItems),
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
  useNativeChatBotQuestionJump({
    isVisible,
    ready: subagentId === null && readPhase === 'ready',
    hostId,
    workspaceId,
    sessionId,
    startHistoryJump,
    beginNavigation: abortNavigation,
    readerLeavesEnd,
    beginQuestionRetention,
    returnToLive,
    conversation
  })
  // A Find hit's loaded row; older history pages from the live tail, never from an older window.
  const revealItem = useCallback(
    (id: string, onFailed?: () => void) => {
      beginNavigation()
      readerLeavesEnd()
      startHistoryJump({ kind: 'item', id, budget: { pages: 0 } }, (result) => {
        if (result !== 'landed') {
          onFailed?.()
        }
      })
    },
    [beginNavigation, readerLeavesEnd, startHistoryJump]
  )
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
    jumpToLatest,
    returnToLive,
    pendingRailId: historyJump.pending?.kind === 'rail' ? historyJump.pending.id : null
  }
}
