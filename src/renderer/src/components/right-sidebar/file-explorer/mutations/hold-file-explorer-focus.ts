import type { RefObject } from 'react'
import { isScriptFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useAppStore } from '@/store/index'

const EXPLORER = '[data-orca-explorer-shell]'
const OWN_PROMPT = '[role="menu"], [role="dialog"]'
const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift'])
// The tab shown after a closed one can still be loading when the operation ends.
const NEXT_TAB_FOCUS_MS = 2000

function closest(target: EventTarget | null, selector: string): Element | null {
  return target instanceof Element ? target.closest(selector) : null
}

/** Closing or remounting the active tab moves focus away, and Undo works only in the explorer. */
export function holdFileExplorerFocus(
  treeRef: RefObject<HTMLElement | null>
): (changed: boolean) => void {
  const { activeWorktreeId } = useAppStore.getState()
  const hold = new AbortController()
  const { signal } = hold
  const release = (): void => hold.abort()
  let lastFocus: HTMLElement | null = null
  let frame = 0

  const rememberFocus = (target: EventTarget | null): void => {
    if (target instanceof HTMLElement && closest(target, EXPLORER)) {
      lastFocus = target
    }
  }
  const returnFocus = (): void => {
    if (
      signal.aborted ||
      useAppStore.getState().activeWorktreeId !== activeWorktreeId ||
      closest(document.activeElement, EXPLORER)
    ) {
      return
    }
    const target = lastFocus?.isConnected ? lastFocus : treeRef.current
    target?.focus()
  }
  const scheduleReturn = (): void => {
    cancelAnimationFrame(frame)
    // Two frames, so a deleted row has left the tree and dropped its focus.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(returnFocus)
    })
  }
  const onPress = (event: Event): void => {
    // Modifiers alone go nowhere, and Undo itself starts with one.
    const pressedNothing =
      event instanceof KeyboardEvent && (event.repeat || MODIFIER_KEYS.has(event.key))
    if (!pressedNothing && !closest(event.target, OWN_PROMPT)) {
      release()
    }
  }
  const onFocusIn = ({ target }: FocusEvent): void => {
    rememberFocus(target)
    if (closest(target, `${EXPLORER}, ${OWN_PROMPT}`)) {
      return
    }
    // The next tab focuses itself by script; a page click or a screen reader does not.
    if (isScriptFocus()) {
      scheduleReturn()
    } else {
      release()
    }
  }
  rememberFocus(document.activeElement)
  window.addEventListener('pointerdown', onPress, { capture: true, signal })
  window.addEventListener('keydown', onPress, { capture: true, signal })
  window.addEventListener('focusin', onFocusIn, { capture: true, signal })

  return (changed) => {
    if (!changed) {
      release()
      return
    }
    scheduleReturn()
    setTimeout(release, NEXT_TAB_FOCUS_MS)
  }
}
