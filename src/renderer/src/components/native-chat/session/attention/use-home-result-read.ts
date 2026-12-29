import { useEffect, type RefObject } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  captureAgentSubjectReads,
  notifyStructuredAttentionView,
  sameStructuredReadTarget,
  subscribeAgentSubjectReads
} from '@/attention/agent-subject-read-actions'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { acknowledgeStructuredAgentSessionAttention } from '@/runtime/native-chat/attention/structured-agent-session-attention-acknowledgment'
import {
  hasMeasurableViewport,
  isNearBottom,
  NATIVE_CHAT_FOLLOW_REARM_PX
} from '../../viewport/scroll/native-chat-autoscroll'

/** A focused pane can still be reading history. Require both the accepted on-screen
 * read and the rendered live tail before retiring a passive Home result. */
export function useHomeResultRead(
  scrollRef: RefObject<HTMLElement | null>,
  live: boolean,
  renderedThrough: number | undefined
): void {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const cursor =
    owner && bot?.chatSessionId === owner.sessionId ? bot.unreadHomeResult?.cursor : undefined
  const rendered =
    live &&
    cursor !== undefined &&
    renderedThrough !== undefined &&
    renderedThrough >= cursor.sequence
  useEffect(() => {
    const viewport = scrollRef.current
    if (!owner || !viewport || !cursor || !rendered) {
      return
    }
    const key = chatPaneKey(owner.sessionId)
    let sent = false
    const atTail = () =>
      hasMeasurableViewport(viewport) && isNearBottom(viewport, NATIVE_CHAT_FOLLOW_REARM_PX)
    const stop = subscribeAgentSubjectReads((_reads, byKey) => {
      const read = byKey.get(key)?.structured
      if (
        sent ||
        !read ||
        read.sessionId !== owner.sessionId ||
        !sameStructuredReadTarget(read.target, owner.target) ||
        read.observedCursor.epoch !== cursor.epoch ||
        read.observedCursor.sequence < cursor.sequence ||
        !atTail()
      ) {
        return
      }
      sent = true
      void acknowledgeStructuredAgentSessionAttention(
        owner.target,
        owner.sessionId,
        cursor,
        'homeResult'
      ).then((ok) => {
        sent = ok
      })
    })
    const check = () => {
      if (!sent && atTail()) {
        const view = captureAgentSubjectReads([key])[0]?.structured
        if (view && sameStructuredReadTarget(view.target, owner.target)) {
          notifyStructuredAttentionView(view)
        }
      }
    }
    const frame = requestAnimationFrame(check)
    viewport.addEventListener('scroll', check)
    const resize = new ResizeObserver(check)
    resize.observe(viewport)
    return () => {
      stop()
      cancelAnimationFrame(frame)
      viewport.removeEventListener('scroll', check)
      resize.disconnect()
    }
  }, [cursor, owner, rendered, scrollRef])
}
