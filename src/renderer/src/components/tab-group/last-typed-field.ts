import { takesTyping } from '@/lib/text-input/focus/takes-typing'

// An editor lays out the note on a line some frames after it shows again.
const FRAMES_UNTIL_SHOWN = 12

// Per editor slot, the field typed in last: the text itself, a note on a line, the find bar, a table's filter.
const lastTypedFields = new WeakMap<Element, HTMLElement>()

export function noteTypedField(slot: Element, target: EventTarget): void {
  if (target instanceof HTMLElement && takesTyping(target)) {
    lastTypedFields.set(slot, target)
  } else if (!(target instanceof HTMLButtonElement)) {
    // A document or a table's cells are used now; a button only acts on what is there.
    lastTypedFields.delete(slot)
  }
}

/** Gives the keyboard back to the slot's last typed field, or calls `otherwise` when that is gone or stays out of
 *  view. Does nothing once something else has taken the keyboard or the tab is no longer in front. */
export function returnToTypedField(
  slot: Element | null,
  isInFront: () => boolean,
  otherwise: () => void
): void {
  const field = slot && lastTypedFields.get(slot)
  let frames = 0
  const claim = (): void => {
    if (document.activeElement !== document.body || !isInFront()) {
      return
    }
    if (!field || !slot.contains(field) || frames === FRAMES_UNTIL_SHOWN) {
      otherwise()
    } else if (field.checkVisibility()) {
      field.focus({ preventScroll: true })
    } else {
      frames += 1
      requestAnimationFrame(claim)
    }
  }
  claim()
}
