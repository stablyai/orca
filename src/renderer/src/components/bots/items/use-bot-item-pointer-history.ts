import { useEffect, type RefObject } from 'react'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useLatestHandler } from '@/lib/use-latest-handler'

const MOUSE_BACK_BUTTON = 3

/** Exits an open BotItemPane on a mouse Back press or a trackpad Back swipe over the pane. */
export function useBotItemPointerHistory(
  root: RefObject<HTMLDivElement | null>,
  paneId: string,
  onBack: () => void
): void {
  const back = useLatestHandler(onBack)
  useEffect(() => {
    const pane = root.current
    if (!pane) {
      return
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button === MOUSE_BACK_BUTTON && !isModalBackdropShown()) {
        event.preventDefault()
      }
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== MOUSE_BACK_BUTTON || isModalBackdropShown()) {
        return
      }
      event.preventDefault()
      // Why: the open item owns Back here; keep window-level workspace Back from firing behind it.
      event.stopPropagation()
      back()
    }
    const unsubscribeSwipe = window.api.ui.onBotItemHistoryBack?.((targetPaneId) => {
      if (targetPaneId === paneId && !isModalBackdropShown()) {
        back()
      }
    })
    pane.addEventListener('mousedown', onMouseDown)
    pane.addEventListener('mouseup', onMouseUp)
    return () => {
      unsubscribeSwipe?.()
      pane.removeEventListener('mousedown', onMouseDown)
      pane.removeEventListener('mouseup', onMouseUp)
    }
  }, [back, paneId, root])
}
