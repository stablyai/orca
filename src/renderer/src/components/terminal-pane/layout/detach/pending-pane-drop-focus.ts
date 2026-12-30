import { toast } from 'sonner'
import { pauseNativeChatRedirect } from '@/components/native-chat/composer/focus/native-chat-typing-redirect'
import { translate } from '@/i18n/i18n'

/** A tab preview can focus its existing shell before the layout owner has moved the pane. */
export function guardPanePreviewFocus(tabId: string, leafId: string, onPointerDown: () => void) {
  const resumeChat = pauseNativeChatRedirect(tabId)
  let notice: string | number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const resume = () => {
    resumeChat()
    window.removeEventListener('focusin', onFocus, true)
    clearTimeout(timer)
    if (notice !== undefined) {
      toast.dismiss(notice)
      notice = undefined
    }
  }
  const check = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) {
      return
    }
    const pane = target.closest<HTMLElement>('.pane[data-leaf-id]')
    if (!pane) {
      return
    }
    const destination =
      pane.closest<HTMLElement>('[data-terminal-tab-id]')?.dataset.terminalTabId === tabId
    const moving = pane.dataset.leafId === leafId
    if (destination && moving) {
      resume()
    } else if (destination || moving) {
      // A chat in the source group can keep focus while both groups are visible.
      target.blur()
    }
  }
  const onFocus = (event: FocusEvent) => check(event.target)
  window.addEventListener('focusin', onFocus, true)
  check(document.activeElement)
  return {
    drop() {
      // A click after the frame arrived still wins over a delayed command reply.
      window.addEventListener('pointerdown', onPointerDown, true)
      timer = setTimeout(() => {
        notice = toast.loading(
          translate('terminal.paneMove.pending', 'Moving pane… Input is paused.')
        )
      }, 250)
    },
    finish() {
      resume()
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }
}
