import { useContext, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { Quote } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { PULL_THRESHOLD } from '../../../../components/list/page-pull-motion'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { EDGE_STRIP_PX } from '../../../../navigation/use-host-stack-back-swipe.web'
import { triggerEdgeBump } from '../../../../platform/haptics/haptics'
import {
  hasHorizontalScrollableAncestor,
  selecting
} from '../../../tabs/use-sidebar-content-swipe.web'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { quoteIntoDraft } from './MobileNativeChatMessageActionsSheet'

/** Dragging the box it sits in to the right quotes the reply, as Quote in the message's menu does. */
export function MobileNativeChatQuoteSwipe({ message }: { message: NativeChatMessage }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { quoteDraftRef } = useContext(MobileNativeChatRowOverlaysContext)
  const markRef = useRef<HTMLDivElement>(null)
  const readText = useEffectEvent(() => {
    const nothingToReport = t('bots.chat.nothingToReport', 'Nothing to report')
    return mobileNativeChatDisplayCopyText(message, nothingToReport)
  })
  useLayoutEffect(() => {
    const mark = markRef.current
    const row = mark?.parentElement
    if (!mark || !row) {
      return
    }
    let held: AbortController | null = null
    const letGo = () => {
      held?.abort()
      row.style.transform = ''
      mark.style.opacity = '0'
    }
    const down = ({ target, touches }: TouchEvent) => {
      const start = touches[0]
      if (touches.length !== 1 || !start || start.clientX <= EDGE_STRIP_PX) {
        return
      }
      if (!(target instanceof Element) || selecting()) {
        return
      }
      // Below zero until the drag turns out to be rightward.
      let pulled = -1
      let bumped = false
      const move = (event: Event) => {
        const touches = event instanceof TouchEvent && event.touches
        const touch = touches && touches[0]
        // Without a composer (a question opened) there is nothing to quote into.
        if (!touch || !quoteDraftRef?.current) {
          letGo()
          return
        }
        const dx = touch.clientX - start.clientX
        if (pulled < 0) {
          const dy = touch.clientY - start.clientY
          // Decided at 8 px, where Android starts to scroll. Sideways means 1.5 times, as for the tab list.
          if (Math.hypot(dx, dy) < 8) {
            return
          }
          if (
            dx < Math.abs(dy) * 1.5 ||
            !readText() ||
            selecting() ||
            // Redrawn already, so whether it scrolls sideways can't be read.
            !target.isConnected ||
            hasHorizontalScrollableAncestor(target, row)
          ) {
            letGo()
            return
          }
          mark.style.top = `${touch.clientY - row.getBoundingClientRect().top}px`
        }
        event.preventDefault()
        if (dx >= PULL_THRESHOLD && !bumped) {
          bumped = true
          triggerEdgeBump()
        }
        pulled = Math.max(dx, 0)
        row.style.transform = `translateX(${pulled}px)`
        mark.style.opacity = pulled >= PULL_THRESHOLD ? '1' : '0.4'
      }
      const end = () => {
        letGo()
        if (pulled >= PULL_THRESHOLD && quoteDraftRef?.current) {
          quoteIntoDraft(quoteDraftRef.current, readText())
        }
      }
      held = new AbortController()
      const { signal } = held
      // Another finger anywhere ends the drag, as does the next touch when this one's end never arrived.
      window.addEventListener('touchstart', letGo, { signal, capture: true, passive: true })
      // On the touched element: a redraw can remove it, and its events then no longer reach the row.
      target.addEventListener('touchmove', move, { signal })
      target.addEventListener('touchend', end, { signal })
      target.addEventListener('touchcancel', letGo, { signal })
      // The browser took the drag to scroll.
      target.addEventListener('pointercancel', letGo, { signal })
    }
    row.addEventListener('touchstart', down, { passive: true })
    return () => {
      letGo()
      row.removeEventListener('touchstart', down)
    }
  }, [quoteDraftRef])
  return (
    <div ref={markRef} aria-hidden="true" style={MARK}>
      <Quote size={16} strokeWidth={2} color={colors.textPrimary} />
    </div>
  )
}

// Waits just off the row's left edge, so the drag brings it in.
const MARK = { position: 'absolute', left: -36, opacity: 0, pointerEvents: 'none' } as const
