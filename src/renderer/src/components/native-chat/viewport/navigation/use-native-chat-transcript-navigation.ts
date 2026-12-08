// One navigation at a time — a rail pick or a diff reveal — pinned until it lands; rail picks and a subagent view's history page through one cancellable history loop.

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { latestAgentSessionContextClearSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatDiffTarget } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { nativeChatSubagentHistoryStep } from '../../subagents/native-chat-subagent-history'
import { nativeChatSlotKeyAt } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatItemLanding, type NativeChatItemView } from './native-chat-item-landing'
import {
  NO_OLDER_PAGES,
  nativeChatRailJumpStep,
  useNativeChatHistoryJump
} from './use-native-chat-history-jump'
import { useNativeChatRailJumpLanding } from './use-native-chat-rail-jump-landing'
import { useNativeChatBotLinkJump } from './use-native-chat-bot-link-jump'
import { useNativeChatMessageReveal } from './use-native-chat-message-reveal'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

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
  isVisible,
  loadEarlier,
  holdHistory,
  releaseHistory,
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
  session: Pick<NativeChatLiveSession, 'sessionId' | 'readPhase' | 'returnToLive'>
  isVisible: boolean
  loadEarlier: () => Promise<NativeChatOlderPageResult>
  /** Keeps paged history loaded while the reader stays at the end. */
  holdHistory: () => void
  releaseHistory: () => void
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  readerLeavesEnd: () => void
  readerAtEnd: () => boolean
  scrollToBottom: () => void
}) {
  const { issue, cancelRailJump, nextRequestId } = request
  const { sessionId, returnToLive, readPhase } = session
  const itemView: NativeChatItemView = {
    journalItems,
    slots,
    waitingSlots,
    conversation,
    scrollRef,
    readerLeavesEnd,
    scrollMessageToTop,
    land: (messageId, offset) =>
      issue({ kind: 'rail', messageId, requestId: nextRequestId(), fromLink: true, offset })
  }
  const requestRailJump = useCallback(
    (item: Pick<NativeChatRailItem, 'id'>) => {
      issue({ kind: 'rail', messageId: item.id, requestId: nextRequestId() })
    },
    [issue, nextRequestId]
  )
  // Whether the bookmark restore took the history hold for its reads, so its give-up can let it go.
  const restoreHoldRef = useRef(false)
  // Another chat or transcript shown: a hold the previous restore took is no longer this one's to release.
  useLayoutEffect(() => {
    restoreHoldRef.current = false
  }, [request.ownerKey])
  const historyJump = useNativeChatHistoryJump({
    step: (target) => {
      if (target.kind === 'item') {
        const landing = nativeChatItemLanding(target, itemView)
        // A restore holds history only once a charged page is read.
        if (landing === 'unloaded' && target.budget === undefined) {
          holdHistory()
        }
        return landing === 'landed' ? 'landed' : landing === 'undrawn' ? 'stop' : 'page'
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
        holdHistory()
      }
      return step === 'cleared' ? 'stop' : step
    },
    beforeBudgetedPage: () => {
      restoreHoldRef.current = true
      holdHistory()
    },
    sessionKey: request.ownerKey,
    isVisible,
    loadEarlier
  })
  const { start: startHistoryJump, abort: abortHistoryJump } = historyJump
  const beginNavigation = useCallback(() => {
    abortHistoryJump()
    cancelRailJump()
  }, [abortHistoryJump, cancelRailJump])
  const { restoring, takeOver } = useNativeChatReadingPosition({
    positionKey: transcriptKey,
    isVisible,
    ready: readPhase === 'ready',
    scrollRef,
    readerAtEnd,
    messageIdAt: (index) => nativeChatSlotKeyAt(slots, index),
    waitingMessageIdAt: (index) => nativeChatSlotKeyAt(waitingSlots, index),
    jumpTo: ({ messageId, offset }, settled, budget) =>
      startHistoryJump({ kind: 'item', id: messageId, offset, budget }, (result) => {
        if (result === 'landed') {
          // A landing leaves the reader browsing there; the hold is theirs now.
          restoreHoldRef.current = false
        } else if (result === 'missing' || result === 'failed' || result === 'deferred') {
          restoreHoldRef.current = false
          releaseHistory()
          if (subagentId === null) {
            scrollToBottom()
          } else {
            startHistoryJump({ kind: 'subagent', agentId: subagentId })
          }
        }
        settled(result)
      }),
    landLoaded: ({ messageId, offset }) =>
      nativeChatItemLanding({ id: messageId, offset }, itemView),
    onGiveUp: () => {
      // Every try was superseded: a hold the restore took for its reads goes too.
      if (restoreHoldRef.current) {
        restoreHoldRef.current = false
        releaseHistory()
      }
      if (subagentId !== null) {
        startHistoryJump({ kind: 'subagent', agentId: subagentId })
      }
    }
  })
  // An explicit navigation or the reader's own scroll ends any restore; going to the newest rows retires its bookmark.
  const takeNavigation = useCallback(
    (retire: boolean, at?: { messageId: string; offset: number }) => {
      beginNavigation()
      restoreHoldRef.current = false
      takeOver(retire, at)
    },
    [beginNavigation, takeOver]
  )
  // Abort paging navigation before any new jump so late history cannot pull the reader back.
  const selectRailItem = useCallback(
    (item: Pick<NativeChatRailItem, 'id' | 'slotIndex'>) => {
      takeNavigation(false, item.slotIndex === null ? undefined : { messageId: item.id, offset: 0 })
      readerLeavesEnd()
      if (item.slotIndex === null) {
        returnToLive?.()
        startHistoryJump({ kind: 'rail', id: item.id })
        return
      }
      requestRailJump(item)
    },
    [takeNavigation, readerLeavesEnd, requestRailJump, returnToLive, startHistoryJump]
  )
  const revealDiff = useCallback(
    (target: NativeChatDiffTarget) => {
      takeNavigation(false, { messageId: target.messageId, offset: 0 })
      readerLeavesEnd()
      issue({ kind: 'diff', target: { ...target, requestId: nextRequestId() } })
    },
    [takeNavigation, issue, nextRequestId, readerLeavesEnd]
  )
  useEffect(() => {
    // A returning reader's own row lies past the subagent's spawn, so its restore pages far enough.
    // Opening a subagent pages to its spawn as before, outside a bookmark's allowance, even once that is spent.
    if (subagentId !== null && isVisible && !restoring()) {
      startHistoryJump({ kind: 'subagent', agentId: subagentId })
    }
  }, [isVisible, restoring, startHistoryJump, subagentId])
  useNativeChatBotLinkJump({
    isVisible,
    ready: readPhase === 'ready',
    sessionId,
    startHistoryJump,
    takeNavigation,
    cancelRailJump,
    releaseHistory,
    scrollToBottom
  })
  // A Find hit's loaded row; older history pages from the live tail, never from an older window.
  const revealItem = useCallback(
    (id: string, onFailed?: () => void) => {
      takeNavigation(false)
      readerLeavesEnd()
      startHistoryJump({ kind: 'item', id, budget: NO_OLDER_PAGES }, (result) => {
        if (result !== 'landed') {
          onFailed?.()
        }
      })
    },
    [takeNavigation, readerLeavesEnd, startHistoryJump]
  )
  const readerTookOver = useCallback(() => takeNavigation(false), [takeNavigation])
  // A send that shows the newest rows: the reader is working at the end now.
  const readerSent = useCallback(() => takeNavigation(true), [takeNavigation])
  const jumpToLatest = useCallback(() => {
    returnToLive?.()
    takeNavigation(true)
    scrollToBottom()
  }, [takeNavigation, returnToLive, scrollToBottom])
  const jumpToMessage = useCallback(
    (messageId: string) => {
      takeNavigation(false, { messageId, offset: 0 })
      readerLeavesEnd()
      issue({ kind: 'rail', messageId, requestId: nextRequestId() })
    },
    [takeNavigation, issue, nextRequestId, readerLeavesEnd]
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
    readerTookOver,
    readerSent,
    selectRailItem,
    revealDiff,
    revealItem,
    jumpToLatest,
    returnToLive,
    pendingRailId: historyJump.pending?.kind === 'rail' ? historyJump.pending.id : null
  }
}
