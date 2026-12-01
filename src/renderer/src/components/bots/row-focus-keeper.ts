// A right-panel row keeps the user's focus while it stays mounted, or comes back under the same identity:
// - its focused control is replaced (Pause becomes Resume, Stop goes when the worker ends) or turns
//   disabled, by itself or by the offline fieldset around the panel: the same slot, else the row's first
//   usable control, else the panel's settings gear;
// - React moves the row's node (a reorder: its own node taken out and put back, seen by a mutation
//   observer on its parent while it holds focus), which drops focus to the page;
// - the row unmounts and a row with the same identity mounts in the same commit (a worker moving from
//   Workers to Completed).
// Focus the user moved away (a press, a touch release, Tab, a screen reader, code) is never taken back:
// an ordinary blur to the page leaves the row's own node in place, even if a neighbour comes or goes.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  isPointerPress,
  trackKeyboardNavigation,
  userInputCount
} from './keyboard-navigation-focus'

/** The panel's settings gear: outside the offline fieldset, so it is usable when nothing else is. */
export const PANEL_CONTROL = '[data-bot-panel-gear]'
const PANEL = '[data-bot-home-panel]'

/** Which of the row's controls had focus: its name, then its place among them. */
export type RowControl = { label: string | null; index: number }

export function controlsOf(row: Element): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>('button')]
}

export function labelOf(control: Element): string | null {
  return control.getAttribute('aria-label') ?? control.textContent
}

/** Connected and not disabled, by itself or by a disabled fieldset around it. */
export function usable(element: Element | null | undefined): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.isConnected &&
    !(element instanceof HTMLButtonElement && element.disabled) &&
    !element.closest('fieldset[disabled]')
  )
}

export function focusElement(element: Element | null | undefined): boolean {
  if (!usable(element)) {
    return false
  }
  element.focus()
  return element.ownerDocument.activeElement === element
}

/** The same control (by name, then by place) if given, else the row's first usable one. */
export function focusRowControl(row: Element | undefined, control: RowControl | null): boolean {
  if (!row) {
    return false
  }
  const controls = controlsOf(row)
  return (
    (control !== null &&
      (focusElement(controls.find((each) => labelOf(each) === control.label)) ||
        focusElement(controls[control.index]))) ||
    controls.some((each) => focusElement(each))
  )
}

export function focusPanelControl(from: Element): boolean {
  return focusElement(from.closest(PANEL)?.querySelector(PANEL_CONTROL))
}

export function focusAtPage(doc: Document): boolean {
  const active = doc.activeElement
  return !active || active === doc.body
}

type Held = RowControl & {
  control: HTMLElement
  parent: Element | null
  /** Its parent's child list while the row holds focus: whether the row's own node was taken out and put
   *  back (a reorder), which a neighbour leaving or arriving never is. */
  watch: MutationObserver | null
  moved: boolean
}

function hold(row: HTMLElement, control: HTMLElement): Held {
  const parent = row.parentElement
  const watch =
    parent && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {}) : null
  watch?.observe(parent!, { childList: true })
  return {
    control,
    label: labelOf(control),
    index: controlsOf(row).indexOf(control),
    parent,
    watch,
    moved: false
  }
}

function release(held: Held | null): void {
  held?.watch?.disconnect()
}

function moved(row: HTMLElement, held: Held): boolean {
  for (const record of held.watch?.takeRecords() ?? []) {
    if ([...record.removedNodes].includes(row)) {
      held.moved = true
    }
  }
  return held.moved || row.parentElement !== held.parent
}

/** The row lost focus it should get back: a disabled control of its own holds it, or focus fell to the
 *  page because its control was replaced, disabled, or its node moved. */
function lost(row: HTMLElement, held: Held): boolean {
  const doc = row.ownerDocument
  const active = doc.activeElement
  if (active && active !== doc.body && row.contains(active)) {
    return !usable(active)
  }
  if (!focusAtPage(doc) || !row.isConnected) {
    return false
  }
  return !row.contains(held.control) || !usable(held.control) || moved(row, held)
}

function restore(row: HTMLElement, held: RowControl): void {
  if (!focusRowControl(row, held)) {
    focusPanelControl(row)
  }
}

/** Focus a row with this identity had when it unmounted, for a row with it that mounts in the same commit. */
const handoffs = new Map<string, RowControl & { inputs: number }>()

/**
 * The row's ref, focus and blur handlers. `identity` names the row across a remount; none for a row whose
 * list places focus itself when it leaves.
 */
export function useRowFocusKeeper(identity?: string): {
  ref: (node: HTMLElement | null) => void
  onFocus: (event: React.FocusEvent) => void
  onBlur: (event: React.FocusEvent) => void
} {
  const node = useRef<HTMLElement | null>(null)
  const held = useRef<Held | null>(null)
  const identityRef = useRef(identity)
  useEffect(trackKeyboardNavigation, [])
  // Every commit: a replaced, disabled or moved control loses focus without a blur event.
  useLayoutEffect(() => {
    identityRef.current = identity
    const row = node.current
    if (!row) {
      return
    }
    const handoff = identity === undefined ? undefined : handoffs.get(identity)
    if (handoff) {
      handoffs.delete(identity!)
      if (focusAtPage(row.ownerDocument) && userInputCount() === handoff.inputs) {
        restore(row, handoff)
      }
    }
    const last = held.current
    if (!last) {
      return
    }
    if (lost(row, last)) {
      restore(row, last)
    }
    release(last)
    const active = row.ownerDocument.activeElement
    held.current = active instanceof HTMLElement && row.contains(active) ? hold(row, active) : null
  })
  useLayoutEffect(
    () => () => {
      const row = node.current
      const key = identityRef.current
      const last = held.current
      release(last)
      held.current = null
      // Layout cleanups run before React removes the row, so its focus is still there.
      if (!row || key === undefined || !last || !row.contains(row.ownerDocument.activeElement)) {
        return
      }
      handoffs.set(key, { label: last.label, index: last.index, inputs: userInputCount() })
      queueMicrotask(() => handoffs.delete(key))
    },
    []
  )
  const ref = useCallback((element: HTMLElement | null) => {
    node.current = element
  }, [])
  const onFocus = useCallback((event: React.FocusEvent) => {
    const row = node.current
    if (row && event.target instanceof HTMLElement && row.contains(event.target)) {
      release(held.current)
      held.current = hold(row, event.target)
    }
  }, [])
  const onBlur = useCallback((event: React.FocusEvent) => {
    const row = node.current
    const next = event.relatedTarget
    if (!row || (next instanceof Node && row.contains(next))) {
      return
    }
    if (next || isPointerPress()) {
      release(held.current)
      held.current = null
      return
    }
    // Focus fell to the page: after the event, tell a move from the user's own blur.
    queueMicrotask(() => {
      const last = held.current
      if (last && lost(row, last)) {
        restore(row, last)
      } else if (!row.contains(row.ownerDocument.activeElement)) {
        release(last)
        held.current = null
      }
    })
  }, [])
  return { ref, onFocus, onBlur }
}
