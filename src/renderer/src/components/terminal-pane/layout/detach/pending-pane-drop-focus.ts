import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** A tab preview can focus its existing shell before the layout owner has moved the pane. */
export function guardPendingPaneDropFocus(
  tabId: string,
  leafId: string,
  onPointerDown: () => void
): () => void {
  let notice: string | number | undefined
  const timer = setTimeout(() => {
    notice = toast.loading(translate('terminal.paneMove.pending', 'Moving pane… Input is paused.'))
  }, 250)
  const resume = () => {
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
    if (
      !pane ||
      pane.closest<HTMLElement>('[data-terminal-tab-id]')?.dataset.terminalTabId !== tabId
    ) {
      return
    }
    if (pane.dataset.leafId === leafId) {
      resume()
    } else {
      target.blur()
    }
  }
  const onFocus = (event: FocusEvent) => check(event.target)
  window.addEventListener('focusin', onFocus, true)
  window.addEventListener('pointerdown', onPointerDown, true)
  check(document.activeElement)
  // A click after the frame arrived still wins over a delayed command reply.
  return () => {
    resume()
    window.removeEventListener('pointerdown', onPointerDown, true)
  }
}
