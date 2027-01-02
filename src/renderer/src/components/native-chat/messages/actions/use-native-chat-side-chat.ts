import { useCallback, useContext, useLayoutEffect, useMemo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  NativeChatForkContext,
  NativeChatSideChatForkPointContext
} from './native-chat-fork-context'
import type {
  NativeChatSideChatForkOffer,
  NativeChatSideChatForkPoint
} from './native-chat-side-chat-fork-point'
import type { NativeChatForkSurface } from './use-native-chat-fork'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'

// Nothing drawn yet means no response to fork through.
const NO_REPLY: NativeChatSideChatForkPoint = { kind: 'no-reply' }

function samePoint(a: NativeChatSideChatForkPoint, b: NativeChatSideChatForkPoint): boolean {
  return a.kind === 'ready' && b.kind === 'ready'
    ? a.throughItemId === b.throughItemId
    : a.kind === b.kind
}

/** `/btw`: fork the chat through its newest finished response and ask there, beside the chat. */
export type NativeChatSideChat = {
  /** Why no side chat can start now. */
  notReadyReason: string | null
  /** A fork from this chat is opening, from its Send until it opened or failed. */
  opening: boolean
  /** The newest finished response a fork can copy through now; a running reply never is one. */
  finishedForkItemId: string | null
  /** Starts one; the reason when it can't start now, else whether it started (with a question:
   *  whether the question went out). */
  open: (question: string) => Promise<{ refused: string } | { started: boolean }>
  /** The transcript's newest response that offers Fork, as drawn; null once it draws nothing. */
  reportForkPoint: (point: NativeChatSideChatForkPoint | null) => void
}

/** Undefined where Orca can't fork this chat, so `/btw` stays the agent's. */
export function useNativeChatSideChat(
  fork: NativeChatForkSurface | undefined
): NativeChatSideChat | undefined {
  // Kept with the chat tab: a chat switched back to reports the same point and redraws nothing.
  const [point, setPoint] = useNativeChatViewGuard('side-chat-fork-point', NO_REPLY)
  const reportForkPoint = useCallback(
    (next: NativeChatSideChatForkPoint | null) =>
      setPoint((last) => {
        // A ready point outlives its transcript: it counts only while the chat still has that row.
        const point = next ?? (last.kind === 'ready' ? last : NO_REPLY)
        return samePoint(last, point) ? last : point
      }),
    [setPoint]
  )
  const t = useTranslate()
  return useMemo(() => {
    // A recap-only fork can't copy the chat a side chat continues, so `/btw` stays the agent's.
    if (!fork || fork.support.kind === 'none') {
      return undefined
    }
    // A rewind may have dropped the reported response before the list said so.
    const finishedForkItemId =
      point.kind === 'ready' && fork.forkableItemIds.has(point.throughItemId)
        ? point.throughItemId
        : null
    const start = (): { refused: string } | { throughItemId: string } => {
      // A fork from this chat is still opening (often this side chat, sent again while its question
      // waits in the composer); say so, as its row's Fork does, rather than "not ready".
      if (fork.pendingItemId !== null) {
        return { refused: t('components.native-chat.fork.pending', 'Forking this chat…') }
      }
      if (fork.support.kind === 'unknown') {
        return {
          refused: t(
            'components.native-chat.sideChat.notReady',
            'Side chats are not ready yet. Try again in a moment.'
          )
        }
      }
      return finishedForkItemId
        ? { throughItemId: finishedForkItemId }
        : { refused: sideChatRefusal(point.kind === 'ready' ? { kind: 'no-reply' } : point, t) }
    }
    const now = start()
    return {
      notReadyReason: 'refused' in now ? now.refused : null,
      opening: fork.pendingItemId !== null,
      finishedForkItemId,
      reportForkPoint,
      open: async (question) => {
        const next = start()
        if ('refused' in next) {
          return next
        }
        const outcome = await fork.request(next.throughItemId, question ? { question } : {})
        return { started: question ? outcome?.question === 'sent' : outcome?.chat !== undefined }
      }
    }
  }, [fork, point, reportForkPoint, t])
}

/** What the transcript needs to find the response `/btw` forks through; undefined where nothing
 *  listens, so it does no fork work at all. */
export function useNativeChatSideChatForkOffer(
  latestTurnKey: string | undefined
): NativeChatSideChatForkOffer | undefined {
  const fork = useContext(NativeChatForkContext)
  const listening = useContext(NativeChatSideChatForkPointContext) !== undefined
  const mode = fork?.support.kind === 'known' ? fork.support.fork : undefined
  const inheritedOriginal =
    fork?.support.kind === 'known' && fork.support.inheritedOriginal === true
  const forkableItemIds = fork?.forkableItemIds
  const contextFloorSequence = fork?.contextFloorSequence
  const inheritedThroughSequence = fork?.inheritedThroughSequence
  return useMemo(
    () =>
      listening && mode && forkableItemIds && contextFloorSequence !== undefined
        ? {
            chat: {
              support: { kind: 'known', fork: mode, inheritedOriginal },
              contextFloorSequence,
              forkableItemIds,
              inheritedThroughSequence
            },
            latestTurnKey
          }
        : undefined,
    [
      contextFloorSequence,
      forkableItemIds,
      inheritedThroughSequence,
      inheritedOriginal,
      latestTurnKey,
      listening,
      mode
    ]
  )
}

/** Tells `/btw` where the drawn transcript offers Fork, each time that changes. */
export function useNativeChatSideChatForkPointReport(
  point: NativeChatSideChatForkPoint | null
): void {
  const report = useContext(NativeChatSideChatForkPointContext)
  const kind = point?.kind
  const throughItemId = point?.kind === 'ready' ? point.throughItemId : undefined
  useLayoutEffect(() => {
    if (kind === 'ready' && throughItemId) {
      report?.({ kind, throughItemId })
    } else if (kind === 'reply-running' || kind === 'no-reply') {
      report?.({ kind })
    }
  }, [kind, report, throughItemId])
  // An unmounted transcript (an empty conversation) has nothing to fork.
  useLayoutEffect(() => () => report?.(null), [report])
}

function sideChatRefusal(
  point: Exclude<NativeChatSideChatForkPoint, { kind: 'ready' }>,
  t: Translate
): string {
  if (point.kind === 'reply-running') {
    return t('components.native-chat.sideChat.replyRunning', 'Available when this reply finishes.')
  }
  return t('components.native-chat.sideChat.noReply', 'Available after the first reply.')
}
