import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  useBotLinkItemTarget,
  consumeBotLinkItem
} from '@/lib/agent-session/open/bot-link-item-target'
// One navigation at a time — a rail pick or a diff reveal — pinned until it lands; rail picks and a subagent view's history page through one cancellable history loop.

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { latestAgentSessionContextClearSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type {
  NativeChatDiffReveal,
  NativeChatDiffTarget
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import { nativeChatSubagentHistoryStep } from '../../subagents/native-chat-subagent-history'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKeyAt
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatRailJumpStep, useNativeChatHistoryJump } from './use-native-chat-history-jump'
import { useNativeChatRailJumpLanding } from './use-native-chat-rail-jump-landing'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'
import { nativeChatRestoreIdentity } from './native-chat-reading-position-entry'
import { nativeChatItemLanding, type NativeChatItemView } from './native-chat-item-landing'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'
import { NativeChatViewTabContext } from '../../pane/ownership/native-chat-view-memory'

type NavigationRequest =
  | { kind: 'diff'; target: NativeChatDiffReveal }
  | { kind: 'rail'; messageId: string; requestId: number; fromLink?: true; offset?: number }

export type NativeChatNavigationRequest = {
  revealedDiff: NativeChatDiffReveal | null
  railJump: { messageId: string; requestId: number; fromLink?: true; offset?: number } | null
  /** The one slot the window keeps mounted until the request lands. */
  revealIndex: number
  issue: (request: NavigationRequest | null) => void
  nextRequestId: () => number
}

export function useNativeChatNavigationRequest(
  slots: readonly NativeChatTranscriptSlot[]
): NativeChatNavigationRequest {
  const [request, issue] = useState<NavigationRequest | null>(null)
  const sequence = useRef(0)
  const nextRequestId = useCallback(() => {
    sequence.current += 1
    return sequence.current
  }, [])
  const revealedDiff = request?.kind === 'diff' ? request.target : null
  const railJump = request?.kind === 'rail' ? request : null
  const revealIndex = nativeChatSlotIndexOf(slots, railJump?.messageId ?? revealedDiff?.messageId)
  return {
    revealedDiff,
    railJump,
    revealIndex,
    issue,
    nextRequestId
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
  sessionKey,
  transcriptKey,
  sessionId,
  ready = true,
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
  sessionKey: string
  /** This transcript within its chat tab: session, subagent and conversation. */
  transcriptKey: string
  sessionId?: string | null
  ready?: boolean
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
  const { issue, nextRequestId } = request
  const restoreIdentity = nativeChatRestoreIdentity(
    useContext(NativeChatViewTabContext)?.tabId,
    transcriptKey
  )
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
    (item: NativeChatRailItem) => {
      issue({ kind: 'rail', messageId: item.id, requestId: nextRequestId() })
    },
    [issue, nextRequestId]
  )
  // Whether the bookmark restore took the history hold for its reads, so its give-up can let it go.
  const restoreHoldRef = useRef(false)
  // Another chat or transcript shown: a hold the previous restore took is no longer this one's to release.
  useLayoutEffect(() => {
    restoreHoldRef.current = false
  }, [restoreIdentity])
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
    identity: restoreIdentity,
    sessionKey,
    isVisible,
    loadEarlier
  })
  const { start: startHistoryJump, abort: beginNavigation } = historyJump
  const { restoring, takeOver } = useNativeChatReadingPosition({
    positionKey: transcriptKey,
    isVisible,
    ready,
    scrollRef,
    readerAtEnd,
    messageIdAt: (index) => nativeChatSlotKeyAt(slots, index),
    waitingMessageIdAt: (index) => nativeChatSlotKeyAt(waitingSlots, index),
    jumpTo: ({ messageId, offset }, settled, budget, identity) =>
      startHistoryJump({ kind: 'item', id: messageId, offset, budget, identity }, (result) => {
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
    (item: NativeChatRailItem) => {
      takeNavigation(false, item.slotIndex === null ? undefined : { messageId: item.id, offset: 0 })
      readerLeavesEnd()
      if (item.slotIndex === null) {
        startHistoryJump({ kind: 'rail', id: item.id })
        return
      }
      requestRailJump(item)
    },
    [takeNavigation, readerLeavesEnd, requestRailJump, startHistoryJump]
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
  const linkTarget = useBotLinkItemTarget((state) => state.target)
  useEffect(() => {
    if (isVisible && ready && linkTarget && linkTarget.sessionId === sessionId) {
      const itemId = linkTarget.itemId
      // A link is an explicit navigation: any restore and its queued retry give way to it; one to the newest
      // rows retires the bookmark, as Jump to latest does.
      takeNavigation(itemId === undefined)
      if (itemId === undefined) {
        consumeBotLinkItem(linkTarget)
        scrollToBottom()
        return
      }
      startHistoryJump({ kind: 'item', id: itemId }, (result) => {
        if (useBotLinkItemTarget.getState().target !== linkTarget) {
          return
        }
        consumeBotLinkItem(linkTarget)
        if (result === 'missing' || result === 'failed') {
          releaseHistory()
          scrollToBottom()
          toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
        }
      })
    }
  }, [
    isVisible,
    ready,
    linkTarget,
    sessionId,
    startHistoryJump,
    takeNavigation,
    releaseHistory,
    scrollToBottom
  ])
  const readerTookOver = useCallback(() => takeNavigation(false), [takeNavigation])
  // A send that shows the newest rows: the reader is working at the end now.
  const readerSent = useCallback(() => takeNavigation(true), [takeNavigation])
  const jumpToLatest = useCallback(() => {
    takeNavigation(true)
    scrollToBottom()
  }, [takeNavigation, scrollToBottom])
  useNativeChatRailJumpLanding({
    railJump: request.railJump,
    slots,
    scrollRef,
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
    jumpToLatest,
    pendingRailId: historyJump.pending?.kind === 'rail' ? historyJump.pending.id : null
  }
}
