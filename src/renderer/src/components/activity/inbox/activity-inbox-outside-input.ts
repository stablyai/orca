import { isVisibleBrowserPage } from '@/components/browser-pane/assemble-chrome/browser-pane-page-selection'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'CapsLock', 'Control', 'Fn', 'Meta', 'Shift'])
const GUEST_SELECTOR = 'iframe, webview'

function watchActivityInboxOutsideInput(
  root: HTMLElement,
  actionsTarget: HTMLElement | null | undefined,
  signal: AbortSignal,
  release: () => void,
  cancelComposerFocus: () => void
): () => void {
  const doc = root.ownerDocument
  const view = doc.defaultView
  if (!view) {
    return () => {}
  }
  const shell = root.closest('[data-sidebar-content-shell]')
  const insideActivity = (target: EventTarget | null): boolean =>
    target instanceof view.Node &&
    (shell?.isConnected
      ? shell.contains(target) &&
        !(target instanceof view.Element && target.closest('[data-sidebar-workspace-footer]'))
      : root.contains(target) || actionsTarget?.contains(target) === true)
  const onPointerDown = (event: PointerEvent): void => {
    cancelComposerFocus()
    if (!insideActivity(event.target)) {
      release()
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      event.repeat ||
      event.key === 'Process' ||
      MODIFIER_KEYS.has(event.key) ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    if (event.key === 'Tab') {
      cancelComposerFocus()
    }
    if (!insideActivity(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
      release()
    }
  }

  let opening = true
  let lastGuest = doc.activeElement?.closest(GUEST_SELECTOR) ?? null
  let blurCheck: number | undefined
  const checkGuest = (target: Element | null): void => {
    const guest = target?.closest(GUEST_SELECTOR) ?? null
    const previous = lastGuest
    lastGuest = guest
    if (!opening && guest && guest !== previous && !insideActivity(guest)) {
      release()
    }
  }
  const onFocus = (event: FocusEvent): void => {
    if (event.target instanceof view.Element) {
      checkGuest(event.target)
    }
  }
  const onBlur = (event: FocusEvent): void => {
    if (event.target !== view || opening) {
      return
    }
    view.clearTimeout(blurCheck)
    blurCheck = view.setTimeout(() => checkGuest(doc.activeElement), 0)
  }
  view.addEventListener('pointerdown', onPointerDown, { capture: true, signal })
  view.addEventListener('keydown', onKeyDown, { capture: true, signal })
  view.addEventListener('focus', onFocus, { capture: true, signal })
  view.addEventListener('blur', onBlur, { signal })
  const unsubscribe = view.api?.ui?.onBrowserPagePointerDown?.(({ browserPageId }) => {
    if (!signal.aborted && isVisibleBrowserPage(doc, browserPageId)) {
      release()
    }
  })
  const cleanup = (): void => {
    view.clearTimeout(blurCheck)
    unsubscribe?.()
  }
  if (signal.aborted) {
    cleanup()
  } else {
    signal.addEventListener('abort', cleanup, { once: true })
  }
  return () => {
    lastGuest = doc.activeElement?.closest(GUEST_SELECTOR) ?? null
    opening = false
  }
}

/** Arm after the opening gesture and before acknowledgement can reenter the inbox. */
export function runActivityInboxOpen(
  root: HTMLElement | null,
  actionsTarget: HTMLElement | null | undefined,
  signal: AbortSignal,
  release: () => void,
  cancelComposerFocus: () => void,
  open: () => void
): void {
  let finishOpening: (() => void) | undefined
  try {
    if (root) {
      finishOpening = watchActivityInboxOutsideInput(
        root,
        actionsTarget,
        signal,
        release,
        cancelComposerFocus
      )
    }
    if (!signal.aborted) {
      open()
    }
  } catch (error) {
    release()
    throw error
  } finally {
    finishOpening?.()
  }
}
