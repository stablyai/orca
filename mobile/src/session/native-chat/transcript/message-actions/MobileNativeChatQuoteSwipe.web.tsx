import { useContext, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { Quote } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { PULL_THRESHOLD } from '../../../../components/list/page-pull-motion'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { EDGE_STRIP_PX } from '../../../../navigation/use-host-stack-back-swipe.web'
import { triggerEdgeBump } from '../../../../platform/haptics/haptics'
import { isLeftwardSwipe } from '../../../../terminal/document/surface-input/sidebar-swipe-handoff'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { quoteIntoDraft } from './MobileNativeChatMessageActionsSheet'

/** Dragging the reply row it sits in to the right quotes it, as Quote in the message's menu does. */
export function MobileNativeChatQuoteSwipe({ message }: { message: NativeChatMessage }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { quoteDraftRef } = useContext(MobileNativeChatRowOverlaysContext)
  const markRef = useRef<HTMLDivElement>(null)
  const quote = useEffectEvent(() => {
    const nothingToReport = t('bots.chat.nothingToReport', 'Nothing to report')
    const text = mobileNativeChatDisplayCopyText(message, nothingToReport)
    if (text && quoteDraftRef?.current) {
      quoteIntoDraft(quoteDraftRef.current, text)
    }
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
      // A drag whose end never arrived is still listening.
      letGo()
      const start = touches[0]
      if (touches.length !== 1 || !start || start.clientX <= EDGE_STRIP_PX || !target) {
        return
      }
      // Below zero until the drag turns out to be rightward.
      let pulled = -1
      const move = (event: Event) => {
        const touches = event instanceof TouchEvent && event.touches
        const touch = touches && touches.length === 1 && touches[0]
        if (!touch) {
          letGo()
          return
        }
        const dx = touch.clientX - start.clientX
        if (pulled < 0) {
          // The tab list's own test, mirrored.
          const rightward = isLeftwardSwipe(-dx, touch.clientY - start.clientY)
          if (!rightward || !quoteDraftRef?.current) {
            if (rightward !== null) {
              letGo()
            }
            return
          }
          mark.style.top = `${touch.clientY - row.getBoundingClientRect().top}px`
        }
        if (dx >= PULL_THRESHOLD && pulled < PULL_THRESHOLD) {
          triggerEdgeBump()
        }
        pulled = Math.max(dx, 0)
        row.style.transform = `translateX(${pulled}px)`
        mark.style.opacity = pulled >= PULL_THRESHOLD ? '1' : '0.4'
      }
      const end = () => {
        letGo()
        if (pulled >= PULL_THRESHOLD) {
          quote()
        }
      }
      held = new AbortController()
      const { signal } = held
      // On the touched element: a redraw can remove it, and its events then no longer reach the row.
      target.addEventListener('touchmove', move, { signal, passive: true })
      target.addEventListener('touchend', end, { signal })
      target.addEventListener('touchcancel', letGo, { signal })
      // The browser took the drag to scroll a wide table or code block.
      target.addEventListener('pointercancel', letGo, { signal })
    }
    // Sideways drags stay with the page; without this the browser takes them as a scroll.
    row.style.touchAction = 'pan-y'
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
