import { useCallback, useLayoutEffect, useRef } from 'react'
import type { BotItemQuestionChatTarget } from '@/components/bots/items/bot-item-question-chat-target'
import {
  isCurrentBotItemQuestionOpen,
  retainQuestionResource,
  useBotItemQuestionChatTarget
} from '@/components/bots/items/bot-item-question-chat-target'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { nativeChatSlotKeyAt } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  readingPositionOf,
  type NativeChatReadingPosition
} from './use-native-chat-reading-position'
import type { NativeChatNavigationRequest } from './use-native-chat-navigation-request'

type SavedWindow = NonNullable<ReturnType<NonNullable<NativeChatLiveSession['beginQuestionLive']>>>
type Checkpoint = {
  target: BotItemQuestionChatTarget
  owner: string
  position: NativeChatReadingPosition
  window: SavedWindow
  attachment: symbol | null
  view: Readonly<React.RefObject<{ owner: string; isVisible: boolean }>>
  release: () => void
}
type Pending = Pick<Checkpoint, 'target' | 'owner' | 'position'> & {
  generation: number
  completionToken: number
}

const checkpoints = new Map<'active', Checkpoint>()

function discardSaved(target?: BotItemQuestionChatTarget): void {
  const saved = checkpoints.get('active')
  if (!saved || (target && saved.target !== target)) {
    return
  }
  checkpoints.delete('active')
  saved.release()
  saved.window.discard()
}

function ownsTarget(target: BotItemQuestionChatTarget): boolean {
  return (
    isWorkspaceOwnedByThisWindow(target.workspaceId, target.hostId) &&
    isTabOwnedByThisWindow(
      target.workspaceId,
      target.tabId ?? structuredAgentSessionTabId(target.sessionId),
      target.hostId
    )
  )
}

export function useNativeChatQuestionCheckpoint({
  session,
  request,
  slots,
  waitingSlots,
  scrollRef,
  isVisible
}: {
  session: Pick<NativeChatLiveSession, 'sessionId'> &
    Partial<Pick<NativeChatLiveSession, 'beginQuestionLive' | 'olderHistoryGeneration'>>
  request: NativeChatNavigationRequest
  slots: readonly NativeChatTranscriptSlot[]
  waitingSlots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  isVisible: boolean
}) {
  const { beginQuestionLive, olderHistoryGeneration } = session
  const attachment = useRef(Symbol('question checkpoint'))
  const revision = useRef(0)
  const pending = useRef<Pending | null>(null)
  const current = useRef({ owner: request.ownerKey, isVisible })
  useLayoutEffect(() => {
    current.current = { owner: request.ownerKey, isVisible }
  })
  const discard = useCallback((target?: BotItemQuestionChatTarget) => {
    revision.current++
    if (checkpoints.get('active')?.attachment === attachment.current) {
      discardSaved(target)
    }
    if (!target || pending.current?.target === target) {
      pending.current = null
    }
  }, [])
  const prepareDiscard = useCallback(() => {
    revision.current++
    const saved = checkpoints.get('active')
    const priorPending = pending.current
    return () => {
      if (saved && checkpoints.get('active') === saved && saved.attachment === attachment.current) {
        discardSaved(saved.target)
      }
      if (pending.current === priorPending) {
        pending.current = null
      }
    }
  }, [])
  useLayoutEffect(
    () => () => {
      revision.current++
      current.current.isVisible = false
      pending.current = null
      const saved = checkpoints.get('active')
      if (saved?.attachment === attachment.current) {
        saved.attachment = null
      }
    },
    []
  )
  const attach = useCallback(
    (target: BotItemQuestionChatTarget) => {
      const saved = checkpoints.get('active')
      if (!saved || saved.target !== target) {
        return
      }
      if (saved.owner !== request.ownerKey || !isVisible || !ownsTarget(target)) {
        discardSaved(target)
        return
      }
      saved.attachment = attachment.current
      saved.view = current
    },
    [isVisible, request.ownerKey]
  )
  const begin = useCallback(
    (target: BotItemQuestionChatTarget): boolean => {
      const root = scrollRef.current
      if (
        !root ||
        !beginQuestionLive ||
        !ownsTarget(target) ||
        useBotItemQuestionChatTarget.getState().target !== target
      ) {
        return false
      }
      const position = readingPositionOf(
        root,
        (index) => nativeChatSlotKeyAt(slots, index),
        (index) => nativeChatSlotKeyAt(waitingSlots, index)
      )
      if (!position) {
        return false
      }
      const saved = beginQuestionLive()
      if (!saved) {
        return false
      }
      discardSaved()
      pending.current = null
      const entry: Checkpoint = {
        target,
        owner: request.ownerKey,
        position,
        window: saved,
        attachment: attachment.current,
        view: current,
        release: () => {}
      }
      entry.release = retainQuestionResource(
        target,
        () => discardSaved(entry.target),
        (next) => {
          if (
            !target.tabId ||
            next.tabId !== target.tabId ||
            next.hostId !== target.hostId ||
            next.workspaceId !== target.workspaceId ||
            next.sessionId !== target.sessionId ||
            entry.owner !== entry.view.current.owner ||
            !entry.view.current.isVisible ||
            !ownsTarget(next)
          ) {
            return false
          }
          entry.target = next
          return true
        }
      )
      checkpoints.set('active', entry)
      return true
    },
    [beginQuestionLive, request.ownerKey, scrollRef, slots, waitingSlots]
  )
  const finish = useCallback((target: BotItemQuestionChatTarget, restore: boolean) => {
    const saved = checkpoints.get('active')
    if (!saved || saved.target !== target || saved.attachment !== attachment.current) {
      return undefined
    }
    checkpoints.delete('active')
    saved.release()
    if (
      !restore ||
      saved.owner !== current.current.owner ||
      !current.current.isVisible ||
      !ownsTarget(target)
    ) {
      saved.window.discard()
      return undefined
    }
    return (completionToken: number | null): void => {
      if (
        completionToken === null ||
        !isCurrentBotItemQuestionOpen(completionToken) ||
        saved.owner !== current.current.owner ||
        !current.current.isVisible ||
        !ownsTarget(target)
      ) {
        saved.window.discard()
        return
      }
      const at = revision.current
      const generation = saved.window.restore(
        () =>
          revision.current === at &&
          saved.owner === current.current.owner &&
          current.current.isVisible &&
          isCurrentBotItemQuestionOpen(completionToken) &&
          ownsTarget(target)
      )
      if (generation !== null) {
        pending.current = {
          target,
          owner: saved.owner,
          position: saved.position,
          generation,
          completionToken
        }
      }
    }
  }, [])
  useLayoutEffect(() => {
    const saved = pending.current
    if (!saved) {
      return
    }
    if (
      !isVisible ||
      saved.owner !== request.ownerKey ||
      !ownsTarget(saved.target) ||
      !isCurrentBotItemQuestionOpen(saved.completionToken)
    ) {
      pending.current = null
      return
    }
    if (olderHistoryGeneration !== -saved.generation) {
      pending.current = null
      return
    }
    pending.current = null
    request.issue({
      kind: 'rail',
      messageId: saved.position.messageId,
      offset: saved.position.offset,
      requestId: request.nextRequestId(),
      fromLink: true
    })
  }, [isVisible, request, olderHistoryGeneration])
  return { begin, finish, discard, attach, prepareDiscard }
}
