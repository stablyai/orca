// One navigation at a time — a rail pick or a diff reveal — pinned until it lands; rail picks and a subagent view's history page through one cancellable history loop.

import { useCallback, useContext, useEffect } from 'react'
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
import { nativeChatSlotKeyAt } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatRailJumpStep, useNativeChatHistoryJump } from './use-native-chat-history-jump'
import { useNativeChatRailJumpLanding } from './use-native-chat-rail-jump-landing'
import { useNativeChatBotLinkJump } from './use-native-chat-bot-link-jump'
import {
  botQuestionJumpStep,
  useNativeChatBotQuestionJump
} from './use-native-chat-bot-question-jump'
import { sequenceOfSlot } from './native-chat-waiting-row'
import { nativeChatItemHistoryStep } from './native-chat-item-history-step'
import { useNativeChatMessageReveal } from './use-native-chat-message-reveal'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'
import { useNativeChatQuestionOwner } from './use-native-chat-question-owner'
import { useNativeChatQuestionCheckpoint } from './use-native-chat-question-checkpoint'
import { useNativeChatNavigationActions } from './use-native-chat-navigation-actions'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'
import {
  hasBotItemQuestionInChat,
  useQuestionAwareNavigation
} from '@/components/bots/items/opening/bot-item-question-chat-target'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'

export { useNativeChatNavigationRequest } from './use-native-chat-navigation-request'
export type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

export type NativeChatNavigationOptions = {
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
  session: Pick<NativeChatLiveSession, 'sessionId' | 'readPhase' | 'readCurrent' | 'returnToLive'> &
    Partial<Pick<NativeChatLiveSession, 'beginQuestionLive' | 'olderHistoryGeneration'>>
  catchUp: NativeChatCatchUp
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
  /** Opens the closed turn that hides this message; false when none does. */
  expandFoldedItem?: (itemId: string) => boolean
}

export function useNativeChatNavigation(options: NativeChatNavigationOptions) {
  const {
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
    beginQuestionRetention,
    scrollRef,
    scrollMessageToTop,
    readerLeavesEnd,
    readerAtEnd,
    scrollToBottom
  } = options
  const { hostId, workspaceId } = useNativeChatQuestionOwner()
  const { issue, cancelRailJump, nextRequestId } = request
  const { sessionId, returnToLive, readPhase } = session
  const {
    begin: beginCheckpoint,
    attach: attachCheckpoint,
    finish: finishCheckpoint,
    prepareDiscard
  } = useNativeChatQuestionCheckpoint(options)
  const requestRailJump = useCallback(
    (item: Pick<NativeChatRailItem, 'id'>) => {
      issue({ kind: 'rail', messageId: item.id, requestId: nextRequestId(), highlight: true })
    },
    [issue, nextRequestId]
  )
  const historyJump = useNativeChatHistoryJump({
    step: (target) => {
      if (target.kind === 'bot-question') {
        return botQuestionJumpStep(target, conversation, slots, request, finishCheckpoint)
      }
      if (target.kind === 'item') {
        return nativeChatItemHistoryStep(target, options)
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
  const abortNavigation = useCallback(() => {
    abortHistoryJump()
    cancelRailJump()
  }, [abortHistoryJump, cancelRailJump])
  const questionScope = { visible: isVisible, hostId, workspaceId, sessionId }
  const questionAwareNavigation = useQuestionAwareNavigation(abortNavigation, questionScope)
  const beginNavigation = useCallback(() => {
    const discard = prepareDiscard()
    questionAwareNavigation()
    discard()
  }, [prepareDiscard, questionAwareNavigation])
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
  const { tabId } = useContext(NativeChatViewTabContext) ?? {}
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
    jumpTo: ({ messageId, offset, sequence }, settled, budget) => {
      // A bookmark never displaces the question the reader asked for; its search would end unreported.
      if (subagentId === null && hasBotItemQuestionInChat(hostId, workspaceId, sessionId, tabId)) {
        settled('aborted')
        return
      }
      startHistoryJump({ kind: 'item', id: messageId, offset, sequence, budget }, settled)
    },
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
    // Questions live in the conversation; a subagent's sheet over it only pauses the search.
    isVisible: isVisible && subagentId === null,
    ready: readPhase === 'ready',
    readCurrent: session.readCurrent,
    hostId,
    workspaceId,
    sessionId,
    startHistoryJump,
    beginNavigation: abortNavigation,
    readerLeavesEnd,
    beginQuestionRetention,
    beginCheckpoint,
    attachCheckpoint,
    finishCheckpoint,
    ownerKey: request.ownerKey,
    returnToLive,
    conversation
  })
  const { revealItem, jumpToLatest, jumpToMessage } = useNativeChatNavigationActions({
    beginNavigation,
    readerLeavesEnd,
    startHistoryJump,
    returnToLive,
    scrollToBottom,
    issue,
    nextRequestId
  })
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
