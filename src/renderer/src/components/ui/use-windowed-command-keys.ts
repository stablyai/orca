import { useLayoutEffect, useRef, useState } from 'react'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** The highlight of a list whose rows are partly unmounted, which cmdk alone can't walk. `ids` names every
 *  row in order; null leaves a short list to cmdk. */
export function useWindowedCommandKeys({
  ids,
  highlighted,
  onHighlight,
  list
}: {
  ids: readonly string[] | null
  highlighted: string
  onHighlight: (id: string) => void
  list: HTMLElement | null
}): {
  commandProps: {
    value: string | undefined
    onValueChange: (id: string) => void
    onPointerMoveCapture: () => void
    onPointerMove: () => void
  }
  /** Whether it moved the highlight. */
  moveByKey: (event: React.KeyboardEvent) => boolean
} {
  // cmdk goes to its first item when the highlighted row leaves the window before the next one is
  // scrolled to. It reads `value` only as that changes, so taking it back needs a render without it.
  const [reasserts, setReasserts] = useState(false)
  const pointing = useRef(false)
  useLayoutEffect(() => {
    if (reasserts) {
      setReasserts(false)
    }
  }, [reasserts])
  return {
    commandProps: {
      value: reasserts ? undefined : highlighted,
      onValueChange: (next) => {
        if (!ids || pointing.current) {
          onHighlight(next)
        } else if (next !== highlighted) {
          setReasserts(true)
        }
      },
      onPointerMoveCapture: () => {
        pointing.current = true
      },
      onPointerMove: () => {
        pointing.current = false
      }
    },
    moveByKey: (event) => {
      if (!ids || isImeOwnedKeyboardEvent(event) || isCommandInputCaretKey(event)) {
        return false
      }
      const { key, ctrlKey } = event
      const down = key === 'ArrowDown' || (ctrlKey && (key === 'j' || key === 'n'))
      const up = key === 'ArrowUp' || (ctrlKey && (key === 'k' || key === 'p'))
      if (!down && !up && key !== 'Home' && key !== 'End') {
        return false
      }
      event.preventDefault()
      const last = ids.length - 1
      const next =
        key === 'Home' || (event.metaKey && up)
          ? 0
          : key === 'End' || (event.metaKey && down)
            ? last
            : Math.max(0, Math.min(last, ids.indexOf(highlighted) + (down ? 1 : -1)))
      const id = ids[next] ?? ''
      onHighlight(id)
      // A row out of the window is scrolled to as it becomes the list's active row.
      list
        ?.querySelector<HTMLElement>(`[cmdk-item][data-value="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
      return true
    }
  }
}
